# Data-sync trace rate limit

## Problem and cause

On 5 December 2026, the 06:00 Phoenix serialized sync chain failed during underwriting and its queue handoff. The 06:45 watchdog restarted it on a new trace, but file quality and its handoff then failed. [Supabase limits nested function-to-function calls](https://supabase.com/docs/guides/functions/recursive-functions) to 30 per trace per 60 seconds. The entire serialized chain shares that trace. Exceeding the limit throws a `RateLimitError` with a retry hint rather than returning HTTP 429, so the existing classifier treated it as permanent.

## Change

The dispatcher records each call immediately before `fetch`, including the six light starts, the chained start, and any failed-start fallbacks. The chained start receives the recent history as optional `traceHops`. The light starts receive snapshots too. Continuations and queue handoffs carry the history forward, including failed attempts; the continuation and its fallback handoff share the same array but outgoing bodies receive copies. Every internal attempt waits until the rolling count permits at most 20 calls in 60 seconds, then records its call time.

History is untrusted: non-arrays and arrays over 50 elements are ignored; non-finite, non-numeric, expired, and more than 5 seconds future timestamps are discarded. Small future skew is clamped to the current time. The sanitized list is also used in newly created run metadata. A missing or invalid history starts empty. Older functions ignore the field; an old hop in a mixed deployment drops it, so subsequent hops start with an incomplete history and remain dependent on bounded retries until the old trace calls expire. Likewise, a normally single-chunk light that unexpectedly continues while other lights are still starting cannot see their later calls. These cases cannot guarantee zero rate-limit rejections.

Only a thrown trace rate limit or an HTTP 429 is retried. Named/runtime `RateLimitError`, the trace-limit message, and a `retry after Nms` hint identify thrown trace limits. An explicit non-429 HTTP status or a network failure is never retried as an internal POST, even if its message mentions a limit. Each POST has at most three retries and 20 seconds of total retry sleep; a retry hint gets 250 ms plus up to 99 ms jitter, and a 429 without a hint uses 1/3/7-second backoff with jitter. Pacing sleep is capped at 62 seconds total per POST across retries. If the budget is insufficient, the POST fails instead of sending early. A failed continuation and its fallback handoff are separate POSTs, so their bounds can both apply within one invocation; work and other existing retries also count against the platform wall clock. Chunk retries retain their original non-retryable status set (400, 401, 403, 404, 409, 422), with rate-limit metadata added.

As on main, any failed dispatcher start, including a non-OK HTTP response or a transport failure, advances to the next queued source, carrying the accumulated dispatch history. A reviewer raised the risk that a 5xx or transport failure may advance while the first chain is already running; addressing this is a follow-up outside the scope of this fix. The existing watchdog covers stranded sources, subject to its alive and timing rules. A failed continuation attempts both the failure update and the dashboard-source alert independently, then hands off once even if either attempt fails. Failures to persist or alert are logged; no headers or credentials are included in the new pacing or retry logs.

## Simulation

The deterministic test models 7 simultaneous dispatch calls followed by 183 chain hops, with production source totals: production 41/94 s, processing 18/31.5 s, underwriting 42/60.7 s, file quality 10/84 s, specialist new 63/467 s, and specialist old 9/49 s. The measured totals do not give each hop's duration. For this stress scenario the first 32 production hops each take 500 ms, the remaining production duration is evenly distributed, and each other source's total is evenly distributed over its hops. The 183 modeled hops are in addition to the 7 dispatch calls. The unthrottled full chain would take 786,200 ms; the old chains below fail before completion.

| Model | Old: completed / rejection / elapsed | Retry only: completed / rejections / wait / elapsed | Pacing + retry: completed / rejections / wait / elapsed |
| --- | --- | --- | --- |
| Fixed 30 calls per 60 s from first call | 23 / 1 / 12,000 ms | 23 / 1 / 0 ms / 12,000 ms | 183 / 0 / 175,717 ms / 961,917 ms |
| Bucket: capacity 30, refill 0.5/s | 30 / 1 / 15,500 ms | 183 / 2 / 2,301 ms / 788,501 ms | 183 / 0 / 175,717 ms / 961,917 ms |

This is a deterministic stress model, not a reconstruction of individual production hop durations or a guarantee for other workloads. The paced chain adds 175,717 ms (2 min 55.717 s) over the hypothetical unthrottled full chain.

For Windows sandboxes that block Deno's test-runner pipe even one file at a time, `deno run --cached-only --no-check --allow-env --allow-read=supabase/functions supabase/functions/_shared/run-tests-sequential.ts` runs the test bodies serially without network access. This fallback does not run Deno's test sanitizers; use the normal `deno test --no-check --allow-env supabase/functions` where the runner works.

## Rollback

Edge functions deploy from `main` via `.github/workflows/deploy.yml`. Revert the merge commit on `main` with `git revert -m 1 <merge-sha>` and push, which redeploys `data-sync` and `data-sync-dispatch`. For an immediate rollback, deploy the previous functions from commit `7660398`:

```sh
supabase functions deploy data-sync --project-ref rvwmxbuycfbmntxkovmn && supabase functions deploy data-sync-dispatch --project-ref rvwmxbuycfbmntxkovmn
```

Vercel promote is not needed because there is no app change. If ever needed, the prior Vercel deploy is `dpl_DDBHinjwSzzhRrGn1cXsA1YrHmua`.
