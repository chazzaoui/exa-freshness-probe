// PROBE 3: the 4 URLs where maxAgeHours:0 returned 0 chars.
// Q1: what does `statuses` say? (probe 2 discarded it)
// Q2: did the failed live crawl overwrite the good cached copy?
//     -> re-read at -1 and compare to the char count probe 2 saw.
const KEY = process.env.EXA_API_KEY;
if (!KEY) throw new Error("EXA_API_KEY not set");

// url -> chars probe 2 got at maxAgeHours -1, BEFORE the failed live crawl
const PRIOR_CACHED = {
  "https://www.reuters.com/world/": 1000,
  "https://coinmarketcap.com/currencies/bitcoin/": 22029,
  "https://www.espn.com/nba/scoreboard": 716,
  "https://github.com/vercel/next.js/releases": 10110,
};

async function get(url, maxAgeHours) {
  const t0 = performance.now();
  const res = await fetch("https://api.exa.ai/contents", {
    method: "POST",
    headers: { "x-api-key": KEY, "Content-Type": "application/json" },
    body: JSON.stringify({ urls: [url], text: true, maxAgeHours }),
  });
  const ms = Math.round(performance.now() - t0);
  const j = await res.json();
  return {
    ms,
    httpStatus: res.status,
    chars: j?.results?.[0]?.text?.length ?? 0,
    cost: j?.costDollars?.total ?? null,
    statuses: j?.statuses ?? null,
    topLevelError: j?.error ?? null,
  };
}

for (const [url, priorCachedChars] of Object.entries(PRIOR_CACHED)) {
  const live = await get(url, 0);
  await new Promise((r) => setTimeout(r, 300));
  const afterCached = await get(url, -1);
  console.log(
    JSON.stringify(
      {
        url,
        priorCachedChars,
        liveNow: { chars: live.chars, cost: live.cost, ms: live.ms, statuses: live.statuses },
        cachedAfterFailedLive: {
          chars: afterCached.chars,
          cost: afterCached.cost,
          ms: afterCached.ms,
          statuses: afterCached.statuses,
        },
        cachePoisoned: priorCachedChars > 0 && afterCached.chars === 0,
      },
      null,
      2,
    ),
  );
  await new Promise((r) => setTimeout(r, 300));
}
