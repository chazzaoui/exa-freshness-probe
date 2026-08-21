// Citation-survival capture. Run once today, once tomorrow, then compare.mjs.
//
// Per query:
//   1. /answer  {text:true}          -> citations[] (id === url, confirmed by probe5)
//   2. /search  {maxAgeHours:-1}     -> the result set the same query resolves to
//   3. intersect the two by URL      -> does /answer cite from its own /search set?
//   4. /contents on every cited URL, at maxAgeHours -1 AND 0
//        -> cached-vs-live divergence on the exact pages the answer leaned on
//
// Everything is stored normalized (whitespace collapsed, lowercased) because raw
// SHA-256 over /contents text is an ad-slot detector, not a change detector:
// probe 2 saw bbc.com move 7,687 -> 7,688 chars and wikipedia 22,668 -> 22,662
// on substantively identical pages. Raw hashes call both "died".
//
// statuses[] is recorded on every /contents call so compare.mjs can drop URLs
// that failed to crawl. ~40% of bot-protected pages return zero characters at
// maxAgeHours:0 (probe 3), and an excluded failure is not the same as a dead page.

import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { writeFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const KEY = process.env.EXA_API_KEY;
if (!KEY) throw new Error("EXA_API_KEY not set");

const HERE = dirname(fileURLToPath(import.meta.url));
const LABEL = process.argv[2];
if (!LABEL) throw new Error("usage: node capture.mjs <label>   e.g. day1");

const QUERIES = [
  "What did Anthropic announce most recently about Claude?",
  "What is the latest news on the US federal funds rate?",
  "What are the most recent developments in the Ukraine ceasefire talks?",
  "What did OpenAI ship this week?",
  "What is the current state of EU AI Act enforcement?",
  "What are the latest NVIDIA earnings results?",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const norm = (s) => (s ?? "").replace(/\s+/g, " ").trim().toLowerCase();
const sha = (s) => createHash("sha256").update(s, "utf8").digest("hex");

async function post(path, body) {
  const t0 = performance.now();
  const res = await fetch(`https://api.exa.ai${path}`, {
    method: "POST",
    headers: { "x-api-key": KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const ms = Math.round(performance.now() - t0);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON error body */ }
  return { ok: res.ok, httpStatus: res.status, ms, json };
}

// ---- pass 1: answers + search sets -----------------------------------------
const queries = [];
for (const query of QUERIES) {
  const ans = await post("/answer", { query, text: true });
  await sleep(250);
  const srch = await post("/search", {
    query, numResults: 10, type: "auto",
    contents: { text: true, maxAgeHours: -1 },
  });
  await sleep(250);

  const citations = (ans.json?.citations ?? []).map((c) => ({
    id: c.id, url: c.url, title: c.title,
    publishedDate: c.publishedDate ?? null,
    answerTextNorm: norm(c.text),
    answerTextHash: sha(norm(c.text)),
    answerTextChars: (c.text ?? "").length,
  }));
  const searchUrls = (srch.json?.results ?? []).map((r) => r.url);
  const citedUrls = citations.map((c) => c.url);
  const overlap = citedUrls.filter((u) => searchUrls.includes(u));

  queries.push({
    query,
    answer: {
      ok: ans.ok, ms: ans.ms, cost: ans.json?.costDollars?.total ?? null,
      hasStatusesField: Object.hasOwn(ans.json ?? {}, "statuses"),
      answerTextChars: (ans.json?.answer ?? "").length,
    },
    search: {
      ok: srch.ok, ms: srch.ms, cost: srch.json?.costDollars?.total ?? null,
      hasStatusesField: Object.hasOwn(srch.json ?? {}, "statuses"),
    },
    citations, searchUrls,
    overlap: {
      citedCount: citedUrls.length,
      searchCount: searchUrls.length,
      inBoth: overlap.length,
      inBothUrls: overlap,
      citedNotInSearch: citedUrls.filter((u) => !searchUrls.includes(u)),
    },
  });
  console.log(
    `[answer] ${query.slice(0, 46).padEnd(46)} cites=${citedUrls.length} ` +
    `search=${searchUrls.length} overlap=${overlap.length} ${ans.ms}ms`,
  );
}

// ---- pass 2: cited URLs, UNIONED with every prior snapshot -----------------
//
// Fetching only today's citations was a design error in the first cut: citation
// retention across 24h turned out to be 54%, so half of day 1's pages were never
// re-fetched and dropped out of the comparison as "not captured". Worse, the
// survivors were survivorship-selected -- exactly the pages /answer chose to keep
// citing -- which biases any staleness number computed over them.
//
// So: fetch today's citations UNION every URL seen in any existing snapshot. A URL
// that stops being cited still gets tracked, which is the only way to tell "the
// page died" from "/answer moved on".
const citedToday = [...new Set(queries.flatMap((q) => q.citations.map((c) => c.url)))];

const carried = new Set();
for (const f of readdirSync(join(HERE, "snapshots")).filter((f) => f.endsWith(".json.gz"))) {
  if (f === `${LABEL}.json.gz`) continue;
  try {
    const prior = JSON.parse(gunzipSync(readFileSync(join(HERE, "snapshots", f))).toString("utf8"));
    for (const pg of prior.pages ?? []) if (!citedToday.includes(pg.url)) carried.add(pg.url);
  } catch (e) {
    console.log(`  ! could not read ${f}: ${e.message}`);
  }
}

const allCited = [...citedToday, ...carried];
console.log(
  `\n[contents] ${allCited.length} URLs = ${citedToday.length} cited today ` +
  `+ ${carried.size} carried from prior snapshots, cached + live each\n`,
);

async function contents(url, maxAgeHours) {
  const r = await post("/contents", { urls: [url], text: true, maxAgeHours });
  const st = r.json?.statuses?.[0] ?? null;
  const text = r.json?.results?.[0]?.text ?? "";
  const n = norm(text);
  return {
    ok: r.ok, ms: r.ms, cost: r.json?.costDollars?.total ?? null,
    status: st?.status ?? null,
    source: st?.source ?? null,
    errorTag: st?.error?.tag ?? null,
    errorHttp: st?.error?.httpStatusCode ?? null,
    chars: text.length, normChars: n.length,
    hash: n.length ? sha(n) : null,
    normText: n,
  };
}

const pages = [];
for (const url of allCited) {
  const cached = await contents(url, -1);
  await sleep(200);
  const live = await contents(url, 0);
  await sleep(200);
  pages.push({ url, citedThisRun: citedToday.includes(url), cached, live });
  const tag = live.errorTag ? ` LIVE-ERR:${live.errorTag}` : "";
  const div = cached.hash && live.hash && cached.hash !== live.hash ? " DIVERGED" : "";
  console.log(
    `  ${url.slice(0, 62).padEnd(62)} cached=${String(cached.chars).padStart(6)} ` +
    `live=${String(live.chars).padStart(6)}${div}${tag}`,
  );
}

// ---- write snapshot --------------------------------------------------------
const snapshot = {
  label: LABEL,
  capturedAt: new Date().toISOString(),
  queries,
  pages,
  spend: Number(
    (
      queries.reduce((a, q) => a + (q.answer.cost ?? 0) + (q.search.cost ?? 0), 0) +
      pages.reduce((a, p) => a + (p.cached.cost ?? 0) + (p.live.cost ?? 0), 0)
    ).toFixed(6),
  ),
};

mkdirSync(join(HERE, "snapshots"), { recursive: true });
const out = join(HERE, "snapshots", `${LABEL}.json.gz`);
writeFileSync(out, gzipSync(Buffer.from(JSON.stringify(snapshot), "utf8")));

const liveErrs = pages.filter((p) => p.live.status === "error").length;
const diverged = pages.filter(
  (p) => p.cached.hash && p.live.hash && p.cached.hash !== p.live.hash,
).length;
const comparable = pages.filter((p) => p.cached.hash && p.live.hash).length;

console.log(`\n=== ${LABEL} ===`);
console.log(`queries          ${queries.length}`);
console.log(`urls fetched     ${allCited.length} (${citedToday.length} cited now, ${carried.size} carried)`);
console.log(`live crawl errs  ${liveErrs}`);
console.log(`cached vs live   ${diverged}/${comparable} diverged today`);
console.log(`spend            $${snapshot.spend.toFixed(4)}`);
console.log(`snapshot         ${out}`);
