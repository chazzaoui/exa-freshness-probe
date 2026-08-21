# Citation survival — runbook

## Re-running

```bash
cd ~/code/exa-freshness-probe
export EXA_API_KEY=...            # or: set -a && . ./.env && set +a
./citation-survival/run-day2.sh <label>
```

Captures under `<label>`, then compares against `day1`. ~$0.16 per capture.

Day 1 ran 2026-08-20 12:25 UTC, day 2 on 2026-08-21 12:56 UTC, 24.5h apart.
Both snapshots are in `snapshots/`. The conclusions are written up in the
repo README, part two -- read that first; this file is the operational detail.

`capture.mjs` now fetches today's citations UNION every URL in every prior
snapshot. The first cut fetched only that day's citations, which combined with
54% citation retention meant half of day 1's pages were never re-fetched. The
day-1/day-2 numbers in the README were taken before that fix.

## What the harness does

`capture.mjs` takes 6 news-shaped queries and, per query, calls `/answer`
(`text:true`) and `/search`, intersects the citation URLs against the search
result set, then pulls every cited URL through `/contents` twice — once at
`maxAgeHours:-1` and once at `0`. Everything is stored whitespace-normalized and
lowercased, with a SHA-256 over the normalized text, into a gzipped snapshot.

`compare.mjs` separates four things that get conflated as "citation rot":

| | what it measures | whose fact |
|---|---|---|
| A | does `/answer` cite the same URLs tomorrow | Exa |
| B | does the text `/answer` served still match the live page | Exa |
| C | did the page itself change, live vs live | the web |
| D | cached vs live on the same day | Exa |

B and D are the pointed ones. C is the one a reader at Exa will correctly
dismiss as "pages change, that is the internet", so it is reported separately
rather than folded into a single headline number.

## Two deliberate design choices

**Normalized, not raw, hashing.** Probe 2 saw bbc.com move 7,687 -> 7,688 chars
and wikipedia 22,668 -> 22,662 on substantively identical pages. A raw SHA-256
calls both "died", so a raw-hash survival number is an ad-slot detector. The
0.9 Jaccard threshold in `compare.mjs` is calibrated off that same probe-2 run.

**Failed crawls are excluded, not counted as deaths.** Any URL whose live crawl
errored or returned zero characters on either day is dropped and reported in its
own bucket. Probe 3 established that a failed live crawl is silent and
nondeterministic, so folding it into a survival rate would inflate the number
with something that is not page death.

## Day 1 results (2026-08-20 12:25 UTC, $0.1570)

- 6 queries, 48 citations, 8 per answer.
- **`/answer` returns no `statuses` field either.** `/contents` has it, `/search`
  and `/answer` do not. Two of the three endpoints give the caller no way to see
  what happened.
- 37/48 (77%) of cited URLs also appear in that query's own `/search` top 10.
- **11/48 (23%) of cited pages could not be live-crawled at all**:
  `CRAWL_LIVECRAWL_TIMEOUT` x9, `CRAWL_UNKNOWN_ERROR` x2.
- The failures cluster by domain: **openai.com 4/4 failed, investor.nvidia.com
  4/4 failed.** For "What did OpenAI ship this week?", every openai.com page the
  answer cited was served from cache and could not be refreshed — and because
  `/answer` carries no `statuses`, the caller cannot see that.
- Index divergence, cached vs live, same day: **12/37 (32%)**.

Both error tags seen today are documented ones, unlike Monday's `CRAWL_HTTP_401`
and `CRAWL_EMPTY_CONTENT`.

## What day 2 adds

The survival number, and a second observation of the failure clustering. Probe 3
showed crawl failures are nondeterministic (CoinMarketCap failed, then succeeded
three minutes later), so openai.com 4/4 is one run, not a property. If day 2
repeats it, it is a finding. If it does not, it is noise and should be reported
as noise.
