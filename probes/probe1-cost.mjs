// PROBE 1: does maxAgeHours / livecrawl change costDollars?
// Three /search calls, identical query, maxAgeHours -1 / 24 / 0.
const KEY = process.env.EXA_API_KEY;
if (!KEY) throw new Error("EXA_API_KEY not set");

const QUERY = "latest developments in AI agent infrastructure";
const ARMS = [
  { label: "maxAgeHours -1 (never livecrawl)", maxAgeHours: -1 },
  { label: "maxAgeHours 24 (fallback-ish)", maxAgeHours: 24 },
  { label: "maxAgeHours 0 (always livecrawl)", maxAgeHours: 0 },
];

for (const arm of ARMS) {
  const body = {
    query: QUERY,
    numResults: 5,
    type: "auto",
    contents: { text: true, maxAgeHours: arm.maxAgeHours },
  };
  const t0 = performance.now();
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "x-api-key": KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const ms = Math.round(performance.now() - t0);
  const json = await res.json();
  if (!res.ok) {
    console.log(`${arm.label}: HTTP ${res.status} ${JSON.stringify(json).slice(0, 300)}`);
    continue;
  }
  console.log(
    JSON.stringify(
      {
        arm: arm.label,
        latencyMs: ms,
        results: json.results?.length ?? 0,
        costDollars: json.costDollars,
        resolvedSearchType: json.resolvedSearchType,
        textChars: (json.results ?? []).reduce((a, r) => a + (r.text?.length ?? 0), 0),
      },
      null,
      2,
    ),
  );
  await new Promise((r) => setTimeout(r, 300));
}
