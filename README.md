# I measured Exa's freshness controls to justify a router, and killed the router

I set out to build a freshness router for Exa. The idea was to inspect result freshness per query and escalate only the stale queries to a live crawl, instead of the two things integrators actually do, which are never escalating and serving stale results, or escalating on every query. The pitch was cost and latency.

I spent twelve minutes and $0.063 measuring the premise first. It did not survive. Escalation is free, the built-in parameter already makes the right call, and a client-side router is strictly less informed than the thing it would replace.

## Cost is flat

`maxAgeHours` caps how old cached content may be before Exa re-crawls. The deprecated `livecrawl` maps onto it: `always` is 0, `never` is -1, `fallback` omits it.

Three `/search` calls, same query, three arms:

| maxAgeHours | costDollars.total | latency |
|---|---|---|
| -1 (never) | $0.007 | 1,621 ms |
| 24 | $0.007 | 12,721 ms |
| 0 (always) | $0.007 | 11,785 ms |

Identical to three decimals. `costDollars.search.neural` was `0.007` in all three. On `/contents` the same holds: $0.001 whether the result is served from cache or crawled live. Failed live crawls cost $0.00.

This is read off the response body, not the pricing page, which mentions no freshness surcharge and turns out to be right.

So the cost axis does not exist. That removes the original pitch entirely.

## Escalation changed nothing on /search

The first probe only compared total character counts per arm, which cannot distinguish "same content" from "different result set". So I ran it again capturing URLs. Four URLs appeared in more than one arm. Every one returned byte-identical text:

| URL | -1 | 24 | 0 |
|---|---|---|---|
| developers.googleblog.com (mcp-stateless) | 14,321 | 14,321 | 14,321 |
| aws.amazon.com (bedrock-agentcore) | 10,332 | 10,332 | 10,332 |
| langchain.com (managed-deep-agents) | 13,680 | 13,680 | 13,680 |
| infoq.com (pod-deployment-unit-ai-agents) | 4,945 | 4,945 | 4,945 |

The only variation between arms was in the fifth result slot, which is neural ranking nondeterminism rather than freshness. Latency across the arms ran from 548 ms to 11.4 s. That is a 21x latency bill for zero content change.

I had planned the `maxAgeHours: 24` arm to answer the obvious reviewer question, "why not just set it". The answer came out inverted. At 24 the content was byte-identical to 0, so the built-in already did the right thing.

## One genuine change in six pages

Ten deliberately fast-moving URLs on `/contents`, fetched at `maxAgeHours: -1` and at `0`, then diffed. Four returned zero characters on the live arm and are excluded here. Six usable pairs:

| URL | Jaccard | reading |
|---|---|---|
| finance.yahoo.com BTC-USD | 0.42 | 2,005 to 4,982 chars, extraction size variance, not new content |
| status.openai.com | 0.85 | real change |
| bbc.com/news | 0.985 | a few words |
| wikipedia Portal:Current_events | 0.995 | a few words |
| news.ycombinator.com | 1.00 | identical |
| apnews.com/hub/business | 1.00 | identical |

Four of six "differed" by the naive test. Only one is a real content change. The Yahoo pair looks like the biggest difference in the table and is not one: the live fetch extracted more of the same page, so the Jaccard drop measures extraction variance. A careless reading counts that as a hit and doubles the apparent result.

Median latency was 201 ms cached against 1,563 ms live, a 7.8x difference, with a worst case of 10.2 s.

## Live crawl fails quietly, about a third of the time

Four of the ten live crawls returned zero characters. The first pass discarded the `statuses` field, so I re-ran those four to see why:

- Reuters: `CRAWL_HTTP_401`
- ESPN scoreboard: `CRAWL_EMPTY_CONTENT`
- GitHub releases: `CRAWL_NOT_FOUND`, a 404 from a bot block
- CoinMarketCap: succeeded on retry, 22,030 chars

The failures cluster on bot-protected pages and they are not deterministic. CoinMarketCap failed, then succeeded three minutes later, same URL, same parameters.

Two of those tags are not in the documented set. Exa's error-codes reference lists
`CRAWL_NOT_FOUND`, `CRAWL_TIMEOUT`, `CRAWL_LIVECRAWL_TIMEOUT`, `SOURCE_NOT_AVAILABLE`,
`UNSUPPORTED_URL` and `CRAWL_UNKNOWN_ERROR`. I saw `CRAWL_HTTP_401` with httpStatusCode
401 and `CRAWL_EMPTY_CONTENT` with httpStatusCode 500, neither of which appears there.
Checked against https://exa.ai/docs/reference/error-codes on 19 August 2026.

The docs do not claim the list is exhaustive, and `CRAWL_UNKNOWN_ERROR` is documented as
a 500-and-above catch-all, so this is a documentation gap rather than a contract
violation. It still bites: a caller switching on the documented tags falls through to an
unhandled branch on both of the ones I actually hit.

The reassuring half: the cache is not poisoned by a failed live crawl, since all four URLs still served good cached copies immediately afterward, and failed crawls cost $0.00.

## The asymmetry, which is the part worth fixing

`/contents` returns a `statuses` array, and each entry carries `source` as either `"cached"` or `"crawled"`. That is a direct signal that escalation happened. No diffing required. I had assumed there was no way to verify an escalation worked, and that assumption was wrong.

`/search` returns no `statuses` field at all. It was `null` in all three arms.

So on the endpoint that a query-level router would wrap, the caller cannot observe whether its own escalation did anything, and cannot see that the crawl silently failed on a third of bot-protected pages. On `/contents` both are visible. Surfacing `statuses` on `/search` would close that gap, and it is the one concrete change I would ask for.

## Why there is no project

The measurement alone meets the kill criteria: no cost delta, and one real content change in six on pages chosen to move fast.

The structural argument is stronger. `maxAgeHours: N` is evaluated server-side against the actual cache timestamp. A client cannot see cache age before the call, and on `/search` cannot see it after the call either. A query-level router would therefore be guessing at exactly the quantity the server already knows, in order to trigger an escalation that is free, 8x to 21x slower, and fails roughly a third of the time without saying so.

That is not a gap in Exa's freshness. It is the opposite. The built-in parameter is better positioned than any client-side wrapper can be, because it is the only thing standing next to the cache timestamp.

## Limits

The usable n is 6, after excluding the four failed crawls. That is small.

I ran a single pass. Re-running is confounded, because the `maxAgeHours: 0` call populates the cache, so the second run's baseline is the first run's escalation. Measuring this properly needs fresh URLs per pass.

Cache age at read time is unknowable from the client, which is the same blindness the router would have suffered. If a page happened to be crawled recently before my cached read, the cached and live copies would agree for reasons that have nothing to do with the index being good.

That bias cuts toward "the index is already fresh", which is the conclusion I drew. It weakens this argument rather than strengthening it. A larger sample with controlled cache ages could still find a meaningful diff rate, and I would not be surprised by it. What it would not change is the structural point, which does not depend on the diff rate at all.

## Reproduction

```bash
export EXA_API_KEY=your_key

# Cost across three freshness arms. maxAgeHours nests under contents on /search.
for age in -1 24 0; do
  curl -s https://api.exa.ai/search \
    -H "x-api-key: $EXA_API_KEY" -H "Content-Type: application/json" \
    -d "{\"query\":\"latest developments in AI agent infrastructure\",\"numResults\":5,\"type\":\"auto\",\"contents\":{\"text\":true,\"maxAgeHours\":$age}}" \
    | jq "{maxAgeHours: $age, cost: .costDollars.total, n: (.results|length)}"
done

# Escalation visibility. maxAgeHours is top level on /contents.
curl -s https://api.exa.ai/contents \
  -H "x-api-key: $EXA_API_KEY" -H "Content-Type: application/json" \
  -d '{"urls":["https://status.openai.com/"],"text":true,"maxAgeHours":0}' \
  | jq '{chars: (.results[0].text|length), cost: .costDollars.total, statuses}'

# The same call against /search returns statuses: null.
```

The four probes as run are in `probes/`. They need Node 18 or later and an
`EXA_API_KEY` in the environment, nothing else. Raw `fetch` throughout, because
`exa-js` pulls in an `openai` dependency that muddies latency numbers.

```bash
export EXA_API_KEY=your_key
node probes/probe1-cost.mjs         # cost across three freshness arms
node probes/probe2-diff.mjs         # 10 fast-moving URLs, cached against live
node probes/probe3-failmode.mjs     # the four zero-character crawls, and cache poisoning
node probes/probe4-search-arms.mjs  # per-URL comparison across arms
```

`probes/probe2-results.json` is the raw output behind the Jaccard table, kept so the
numbers above can be checked rather than taken on trust. Probe 2 overwrites it on each
run, and the URLs it targets are chosen to move, so a rerun will not reproduce these
figures exactly. The structural claims do not depend on that.

Total spend for everything above was $0.063.
