// Day-2 analysis. usage: node compare.mjs day1 day2
//
// Reports four different things that all get sloppily called "citation rot":
//
//   A. citation-set stability  - does /answer cite the same URLs tomorrow?
//   B. citation staleness      - does the text /answer SERVED as a citation still
//                                match the live page? (an Exa fact)
//   C. page churn              - did the page itself change, live vs live?
//                                (a fact about the web, not about Exa)
//   D. index divergence        - cached vs live on the same day (an Exa fact)
//
// B and D are the pointed ones. C is the one a reader at Exa will correctly
// dismiss as "pages change, that is the internet".
//
// Any URL whose live crawl errored, or returned zero characters, on EITHER day is
// excluded and counted separately. A failed crawl is not a dead page.

import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const [aLabel, bLabel] = process.argv.slice(2);
if (!aLabel || !bLabel) throw new Error("usage: node compare.mjs day1 day2");

const load = (l) =>
  JSON.parse(gunzipSync(readFileSync(join(HERE, "snapshots", `${l}.json.gz`))).toString("utf8"));
const A = load(aLabel), B = load(bLabel);

function jaccard(a, b) {
  const S = new Set(a.split(" ")), T = new Set(b.split(" "));
  if (!S.size && !T.size) return 1;
  let i = 0;
  for (const t of S) if (T.has(t)) i++;
  return i / (S.size + T.size - i);
}
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(0)}%` : "n/a");
const r4 = (x) => Number(x.toFixed(4));
const usable = (p) => p && p.live.status !== "error" && p.live.normChars > 0;

console.log(`${aLabel} ${A.capturedAt}\n${bLabel} ${B.capturedAt}`);
const hrs = (new Date(B.capturedAt) - new Date(A.capturedAt)) / 36e5;
console.log(`elapsed ${hrs.toFixed(1)}h\n`);

// ---- A. citation-set stability --------------------------------------------
console.log("A. CITATION-SET STABILITY  (does /answer cite the same URLs?)");
const bByQuery = new Map(B.queries.map((q) => [q.query, q]));
let setRows = [];
for (const qa of A.queries) {
  const qb = bByQuery.get(qa.query);
  if (!qb) continue;
  const ua = new Set(qa.citations.map((c) => c.url));
  const ub = new Set(qb.citations.map((c) => c.url));
  const kept = [...ua].filter((u) => ub.has(u)).length;
  setRows.push({ query: qa.query, day1: ua.size, day2: ub.size, kept,
    retention: ua.size ? r4(kept / ua.size) : null });
  console.log(`   ${qa.query.slice(0, 50).padEnd(50)} ${kept}/${ua.size} kept`);
}
const totA = setRows.reduce((s, r) => s + r.day1, 0);
const totKept = setRows.reduce((s, r) => s + r.kept, 0);
console.log(`   overall citation retention: ${totKept}/${totA}  ${pct(totKept, totA)}\n`);

// ---- overlap with /search (measured same-day, reported from both) ----------
console.log("   /answer citations that also appear in the same query's /search set:");
for (const snap of [A, B]) {
  const cited = snap.queries.reduce((s, q) => s + q.overlap.citedCount, 0);
  const both = snap.queries.reduce((s, q) => s + q.overlap.inBoth, 0);
  console.log(`     ${snap.label}: ${both}/${cited}  ${pct(both, cited)}`);
}
console.log();

// ---- B/C/D. per-page ------------------------------------------------------
const bPages = new Map(B.pages.map((p) => [p.url, p]));
const citedTextA = new Map();
for (const q of A.queries) for (const c of q.citations) citedTextA.set(c.url, c.answerTextNorm);

const rows = [], excluded = [];
for (const pa of A.pages) {
  const pb = bPages.get(pa.url);
  if (!pb) { excluded.push({ url: pa.url, why: "not captured on day2" }); continue; }
  if (!usable(pa) || !usable(pb)) {
    excluded.push({ url: pa.url, why: `live crawl unusable (${aLabel}:${pa.live.errorTag ?? pa.live.normChars + "ch"}, ${bLabel}:${pb.live.errorTag ?? pb.live.normChars + "ch"})` });
    continue;
  }
  const citedText = citedTextA.get(pa.url) ?? "";
  rows.push({
    url: pa.url,
    staleness: citedText ? r4(jaccard(citedText, pb.live.normText)) : null,  // B
    churn: r4(jaccard(pa.live.normText, pb.live.normText)),                   // C
    churnIdentical: pa.live.hash === pb.live.hash,
    divergenceA: pa.cached.hash && pa.live.hash ? r4(jaccard(pa.cached.normText, pa.live.normText)) : null, // D
    divergenceB: pb.cached.hash && pb.live.hash ? r4(jaccard(pb.cached.normText, pb.live.normText)) : null,
  });
}

const mean = (xs) => (xs.length ? r4(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
const THRESH = 0.9; // below this = a real content change, per probe 2 calibration

console.log(`B. CITATION STALENESS  (text /answer served vs live page on ${bLabel})`);
const st = rows.map((r) => r.staleness).filter((x) => x !== null);
console.log(`   mean jaccard ${mean(st)}   below ${THRESH}: ${st.filter((x) => x < THRESH).length}/${st.length}  ${pct(st.filter((x) => x < THRESH).length, st.length)}\n`);

console.log(`C. PAGE CHURN  (live ${aLabel} vs live ${bLabel}) - a web fact, not an Exa fact`);
const ch = rows.map((r) => r.churn);
console.log(`   mean jaccard ${mean(ch)}   byte-identical ${rows.filter((r) => r.churnIdentical).length}/${rows.length}   below ${THRESH}: ${ch.filter((x) => x < THRESH).length}/${ch.length}\n`);

console.log("D. INDEX DIVERGENCE  (cached vs live, same day)");
for (const [lbl, key] of [[aLabel, "divergenceA"], [bLabel, "divergenceB"]]) {
  const d = rows.map((r) => r[key]).filter((x) => x !== null);
  console.log(`   ${lbl}: mean ${mean(d)}   below ${THRESH}: ${d.filter((x) => x < THRESH).length}/${d.length}  ${pct(d.filter((x) => x < THRESH).length, d.length)}`);
}

console.log(`\nEXCLUDED ${excluded.length} of ${A.pages.length} pages:`);
for (const e of excluded) console.log(`   ${e.url.slice(0, 70)}  ${e.why}`);

console.log("\nMOST-CHANGED (by staleness, lowest first):");
for (const r of rows.filter((r) => r.staleness !== null).sort((a, b) => a.staleness - b.staleness).slice(0, 8)) {
  console.log(`   ${String(r.staleness).padEnd(7)} churn=${String(r.churn).padEnd(7)} ${r.url.slice(0, 62)}`);
}
console.log(`\nspend  ${aLabel} $${A.spend.toFixed(4)}  ${bLabel} $${B.spend.toFixed(4)}`);
