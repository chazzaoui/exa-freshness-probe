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

*(Partly addressed: an opt-in `crawlDate` field can be enabled on `/search`, which would reveal whether a crawl happened. It does not carry failure reasons. See the update at the end.)*

## Why there is no project

The measurement alone meets the kill criteria: no cost delta, and one real content change in six on pages chosen to move fast.

The second argument is that `maxAgeHours: N` is evaluated server-side against the actual cache timestamp, per URL, in one parameter and with no extra round-trip. A router would replicate that at query granularity, which is coarser, to trigger an escalation that is free, 8x to 21x slower, and fails roughly a third of the time without saying so.

I originally wrote something stronger here: that a client *cannot* see cache age, making the router structurally impossible. That was wrong, and [the update below](#update-2026-08-21-crawldate-exists-and-i-was-wrong-about-cache-age) explains why. The conclusion holds, but the router is unnecessary rather than impossible, which is a weaker claim and the correct one.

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

---

# Part two: I measured citation survival, and that did not survive either

The obvious follow-up to the router was citation freshness. `/answer` returns
`citations[]`, so: do the pages Exa cites still say what they said tomorrow? I
built the harness, ran it two days running, and the finding dissolved under the
checks. The mechanism that dissolved it is more interesting than the finding
would have been.

## The harness

Six news-shaped queries. Per query, `/answer` with `text:true` and `/search`,
intersecting the citation URLs against the search result set, then every cited
URL through `/contents` twice, at `maxAgeHours:-1` and at `0`. Everything stored
whitespace-normalized and lowercased with a SHA-256 over the normalized text.

`compare.mjs` separates four things that get conflated as "citation rot":

| | measures | whose fact |
|---|---|---|
| A | does `/answer` cite the same URLs tomorrow | Exa |
| B | does the text `/answer` served still match the live page | Exa |
| C | did the page itself change, live vs live | the web |
| D | cached vs live on the same day | Exa |

Separating C from B is the whole point. Pages change overnight; that is the
internet, not a property of a search API, and folding it into one headline number
would have produced a scary figure that means nothing.

## What came back, 24.5 hours apart

Citation retention was **26/48, 54%**. Per query it ranged from 2/8 on the Fed
and Ukraine queries to 7/8 on NVIDIA earnings. Fast topics churn hardest, which
is what you would want.

Citation staleness looked like the finding: mean Jaccard **0.8888**, with
**7/17 (41%)** below the 0.9 threshold, up from 22% measured same-day.

Then the checks.

## Why staleness was not a finding

**The comparable set was survivorship-selected, and that was my bug.** The first
`capture.mjs` fetched only the URLs cited *that day*. With 54% retention, half of
day 1's pages were never re-fetched and fell out as "not captured": 20 of the 31
exclusions. Worse, the survivors are exactly the pages `/answer` chose to keep
citing, so any staleness number over them is biased by an unknown amount in an
unknown direction. Fixed now — capture unions today's citations with every URL in
every prior snapshot — but the numbers above were taken before the fix and the
n=17 is what it is.

**Length asymmetry explains part of the rest.** Comparing `/answer`'s citation
text against `/contents` text only means something if they are the same kind of
object. Mostly they are: 16 of 18 within 5% on length. But
`digital-strategy.ec.europa.eu/.../ai-act-governance` returned 11,852 chars via
`/answer` against 3,916 via `/contents`, a 3x extraction asymmetry, and it was
the second-worst "staleness" score in the run. That is two endpoints extracting
differently, not a stale citation.

**The clean cut leaves n=1.** Isolating the 10 pages whose live fetches were
byte-identical across both days, so the page provably did not change, only 2
diverged from their cited text. One is the 3x extraction case above. The other is
an AP News page where both sides are capped at exactly 1000 characters but they
are different 1000 characters. One genuine internal inconsistency is an
observation, not a result.

## The part that looked real for a day

On day 1, 11 of 48 cited pages could not be live-crawled, and the failures
clustered perfectly by domain: openai.com 4/4, investor.nvidia.com 4/4. Since
crawl failures are known to be nondeterministic, day 2 was the retest.

It held:

| domain | re-captured | failed day 1 | failed day 2 | failed both |
|---|---|---|---|---|
| openai.com | 3 | 3 | 3 | **3** |
| help.openai.com | 1 | 1 | 1 | **1** |
| investor.nvidia.com | 3 | 3 | 3 | **3** |
| wsgr.com | 1 | 1 | 0 | 0 |
| nvidianews.nvidia.com | 1 | 0 | 1 | 0 |

Seven URLs, three domains, both days. The two that flipped are what make it
convincing: transient failures do flip, and these did not.

The story wrote itself. Exa cites primary sources it cannot refresh, and because
`/answer` returns no `statuses` field, the caller cannot see it. For "What did
OpenAI ship this week?", every openai.com page the answer leaned on was served
from cache and could not be re-crawled on either day.

## Three checks killed it

**Did the cached copy update anyway?** For the seven URLs failing livecrawl on
both days, **4 of 7 cached copies changed** between day 1 and day 2. But
"changed" is doing less work than it looks:

| delta | reading |
|---|---|
| +755 chars | `openai.com/products/release-notes/`, 2,719 to 3,474, gained an August 18 entry it had been missing. A genuine refresh. |
| +55 chars | `help.openai.com`, 0.03% of 182k. Noise. |
| -3 chars | `openai.com/index/improving-gpt-5-6...`. Noise. |
| -558 chars | `investor.nvidia.com/financial-info/quarterly-results/`, 725 down to 167. The cached copy got **worse**, losing its year list and press-release links. |

So exactly **one** of seven is unambiguously newer content. Two are below the
noise floor this repo established in part one, and one went backwards. That is
still enough to falsify "cites sources it cannot refresh" -- a page that gains an
August 18 entry while its on-demand crawl is failing is being refreshed by some
other path -- but it does not support the stronger claim that the index is
keeping up across the board. On this sample it demonstrably is not, in one case.

The single degradation is n=1 on a navigation-heavy page and may be extraction
variance rather than a real cache regression. I have not chased it.

**Is the cached content junk?** No. Sampling the cached text shows real article
content on every one, not a bot-block interstitial.

**Is this Exa's crawler or the sites?** All five URLs return **HTTP 403 to a
normal browser user-agent via curl**, in under 150 ms. These domains block
automated clients at the edge. Exa is not failing to crawl them; it is being
refused, like everyone else.

## What is actually true

1. openai.com, help.openai.com and investor.nvidia.com 403 automated clients.
2. Exa's on-demand `maxAgeHours: 0` therefore times out on them, reproducibly.
3. Exa's index refreshes at least some of them anyway through another path: one
   of the seven gained genuinely newer content while its on-demand crawl failed.
   Two others moved by less than the noise floor, and one lost 77% of its cached
   text.
4. The caller cannot see step 2, because `/answer` and `/search` carry no
   `statuses` field.

Steps 1 to 3 are a search API dealing with hostile domains, and mostly dealing
with them. The honest summary is narrower than "the index came out of this
looking good": it kept at least one blocked page current, held three steady, and
degraded one. Step 4 is the same observability gap documented in part one, and it
is the only complaint here.

It also means the harm implied in part one is smaller than it reads. Every factual
claim there stands, but a silent livecrawl failure does not automatically leave
you on stale content, because at least some of those pages are refreshed by
another path.

## Limits

The usable n was 17 of 48, survivorship-selected, before the union fix. Six
queries on one account. The curl check was run from a residential IP, so it shows
those domains refuse ordinary automated clients; it does not establish what they
serve to Exa's crawler specifically.

The seven both-day failures were six `CRAWL_LIVECRAWL_TIMEOUT` plus one URL that
timed out on day 1 and returned `CRAWL_UNKNOWN_ERROR` on day 2, so "timed out on
both days" would be wrong; they failed to live-crawl on both days.

This repo keeps the probe scripts and the raw captures for probe 2 and for both
citation-survival days. Probes 1, 3 and 4 print to stdout and their raw output was
not retained, so those figures are reproducible by re-running rather than
checkable against a stored artifact.

Two captures, `$0.157` and `$0.155`. Everything on this page, both parts, cost
`$0.38`.


---

# Update, 2026-08-21: `crawlDate` exists, and I was wrong about cache age

Tanishq at Exa support replied to the email this repo was written to accompany,
and corrected a claim in it. Reproducing the relevant part:

> For freshness reasoning on `/search`, we can return a `crawlDate` timestamp on
> each result that tells you when the page was last crawled. That gives you a
> direct cache-age signal without needing to diff content. It does not include
> crawl failure reasons the way `/contents` does.

I had written that a client cannot see cache age, and built the structural half
of the router argument on it. That is wrong. `crawlDate` is opt-in per account
rather than on by default, which is why it never appeared: re-checking after the
reply, `/search` results carry `id, title, url, publishedDate, author, text,
image, favicon` and no `crawlDate`, and `/contents` results likewise. So every
number on this page was measured correctly against the API as it behaved for this
account. The error was in the sweeping claim, not the data.

**What changes.** The router is unnecessary, not impossible. With `crawlDate` a
client would hold the same timestamp the server uses, so "strictly less informed"
is dead. What survives is the plainer argument: `maxAgeHours: N` already does
per-URL freshness server-side, in one parameter, for free, and a query-level
router would reimplement it at coarser granularity with an extra round-trip. That
was always the stronger objection. I led with the more dramatic one, and the more
dramatic one was the one that broke.

**What does not change.** Cost is flat across `maxAgeHours` arms. Escalation
returned byte-identical content on every URL appearing in more than one arm. Live
crawls fail silently and nondeterministically on bot-protected domains.
`crawlDate` carries no failure reasons, so the request to surface `statuses` on
`/search` stands, and Exa has logged it.

**What it opens.** The premise underneath this whole project -- that cache age
predicts content divergence -- was untestable from the client and I treated it as
unknowable. With `crawlDate` it is directly testable. I have not run it.

Exa also confirmed the main result in their own words: "escalation is free, cost
is flat, and the server already makes the freshest available choice per result. A
client-side freshness router would indeed be less informed."
