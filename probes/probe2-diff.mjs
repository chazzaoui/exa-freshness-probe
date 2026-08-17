// PROBE 2: does escalation change the returned content?
// 10 fast-moving URLs, /contents at maxAgeHours -1 (cached) then 0 (live).
// Records latency, cost, char delta, and a normalized similarity.
import { writeFileSync } from "node:fs";

const KEY = process.env.EXA_API_KEY;
if (!KEY) throw new Error("EXA_API_KEY not set");

const URLS = [
  "https://news.ycombinator.com/",
  "https://www.reuters.com/world/",
  "https://apnews.com/hub/business",
  "https://finance.yahoo.com/quote/BTC-USD/",
  "https://coinmarketcap.com/currencies/bitcoin/",
  "https://en.wikipedia.org/wiki/Portal:Current_events",
  "https://www.espn.com/nba/scoreboard",
  "https://github.com/vercel/next.js/releases",
  "https://status.openai.com/",
  "https://www.bbc.com/news",
];

async function getContents(url, maxAgeHours) {
  const t0 = performance.now();
  const res = await fetch("https://api.exa.ai/contents", {
    method: "POST",
    headers: { "x-api-key": KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ urls: [url], text: true, maxAgeHours }),
  });
  const ms = Math.round(performance.now() - t0);
  const json = await res.json();
  return {
    ok: res.ok,
    status: res.status,
    ms,
    cost: json?.costDollars?.total ?? null,
    text: json?.results?.[0]?.text ?? "",
    statusesTag: json?.statuses?.[0]?.status ?? null,
    error: res.ok ? null : JSON.stringify(json).slice(0, 200),
  };
}

// normalize: collapse whitespace, lowercase — so trivial reformatting isn't counted
const norm = (s) => s.replace(/\s+/g, " ").trim().toLowerCase();

// token-level Jaccard, cheap and adequate for "did the page change"
function jaccard(a, b) {
  const A = new Set(norm(a).split(" "));
  const B = new Set(norm(b).split(" "));
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

const rows = [];
for (const url of URLS) {
  const cached = await getContents(url, -1);
  await new Promise((r) => setTimeout(r, 200));
  const live = await getContents(url, 0);
  const identical = norm(cached.text) === norm(live.text);
  rows.push({
    url,
    cachedOk: cached.ok,
    liveOk: live.ok,
    cachedMs: cached.ms,
    liveMs: live.ms,
    cachedCost: cached.cost,
    liveCost: live.cost,
    cachedChars: cached.text.length,
    liveChars: live.text.length,
    identical,
    jaccard: Number(jaccard(cached.text, live.text).toFixed(4)),
    charDeltaPct:
      cached.text.length === 0
        ? null
        : Number(
            (
              (Math.abs(live.text.length - cached.text.length) / cached.text.length) *
              100
            ).toFixed(2),
          ),
    cachedErr: cached.error,
    liveErr: live.error,
  });
  console.log(JSON.stringify(rows.at(-1)));
  await new Promise((r) => setTimeout(r, 200));
}

const usable = rows.filter((r) => r.cachedOk && r.liveOk && r.cachedChars > 0 && r.liveChars > 0);
const differed = usable.filter((r) => !r.identical);
const summary = {
  urlsAttempted: rows.length,
  usable: usable.length,
  differed: differed.length,
  meanJaccardAllUsable: usable.length
    ? Number((usable.reduce((a, r) => a + r.jaccard, 0) / usable.length).toFixed(4))
    : null,
  meanJaccardAmongDiffered: differed.length
    ? Number((differed.reduce((a, r) => a + r.jaccard, 0) / differed.length).toFixed(4))
    : null,
  medianCachedMs: median(usable.map((r) => r.cachedMs)),
  medianLiveMs: median(usable.map((r) => r.liveMs)),
  totalCachedCost: sum(rows.map((r) => r.cachedCost ?? 0)),
  totalLiveCost: sum(rows.map((r) => r.liveCost ?? 0)),
};
function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
}
function sum(a) {
  return Number(a.reduce((x, y) => x + y, 0).toFixed(6));
}

console.log("\n=== SUMMARY ===");
console.log(JSON.stringify(summary, null, 2));
writeFileSync(
  new URL("./probe2-results.json", import.meta.url),
  JSON.stringify({ rows, summary }, null, 2),
);
