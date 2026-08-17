// PROBE 4: firm up probe 1's soft spot.
// Probe 1 showed maxAgeHours 24 and 0 returning byte-identical total text,
// but did not record WHICH urls came back, so "24 behaves like 0" was inferred
// from a char count. Capture urls + per-result statuses.source this time.
const KEY = process.env.EXA_API_KEY;
if (!KEY) throw new Error("EXA_API_KEY not set");

const QUERY = "latest developments in AI agent infrastructure";
const ARMS = [-1, 24, 0];

for (const maxAgeHours of ARMS) {
  const t0 = performance.now();
  const res = await fetch("https://api.exa.ai/search", {
    method: "POST",
    headers: { "x-api-key": KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      query: QUERY,
      numResults: 5,
      type: "auto",
      contents: { text: true, maxAgeHours },
    }),
  });
  const ms = Math.round(performance.now() - t0);
  const j = await res.json();
  const bySource = {};
  for (const s of j.statuses ?? []) {
    const k = s.source ?? s.status ?? "unknown";
    bySource[k] = (bySource[k] ?? 0) + 1;
  }
  console.log(
    JSON.stringify(
      {
        maxAgeHours,
        latencyMs: ms,
        cost: j.costDollars?.total,
        urls: (j.results ?? []).map((r) => r.url),
        chars: (j.results ?? []).map((r) => r.text?.length ?? 0),
        sourceBreakdown: bySource,
        rawStatuses: j.statuses ?? null,
      },
      null,
      2,
    ),
  );
  await new Promise((r) => setTimeout(r, 400));
}
