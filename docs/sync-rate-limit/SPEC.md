# Data-sync trace rate limit

## Problem and cause

On 5 December 2026, the 06:00 Phoenix serialized sync chain failed during underwriting and its queue handoff. The 06:45 watchdog restarted it on a new trace, but file quality and its handoff then failed. [Supabase limits nested function-to-function calls](https://supabase.com/docs/guides/functions/recursive-functions) to 30 per trace per 60 seconds. The entire serialized chain shares that trace. Exceeding the limit throws a `RateLimitError` with a retry hint rather than returning HTTP 429, so the existing classifier treated it as permanent.

## Change

Continuations and queue handoffs carry optional recent `traceHops` timestamps. Every internal attempt waits until the rolling count permits at most 20 calls in 60 seconds, then records its call time. The shared history includes failed attempts and is passed to a fallback handoff. Invalid or missing history is empty; older functions ignore the optional field. An old version in the middle of a mixed-version chain will not forward the history, so pacing resumes with an empty history after that hop.

Trace rate-limit errors use their retry hint plus a small pad and jitter. Other transient errors use the existing backoff. Each internal POST has at most three retries and 20 seconds of extra retry sleep. Other 4xx responses are not retried. Pacing can add up to about a minute per attempt and the platform's per-invocation wall-clock limit still applies. Retrying a 5xx or network error can duplicate a call if the callee accepted it but the response was lost; the existing watchdog and handoff safeguards do not eliminate that ambiguity.

## Simulation

The deterministic test uses a 30-call fixed 60-second trace window and 90 calls spanning six sources. At 500 ms of work per hop, both the old chain and the retry-only chain fail at hop 31 (the retry hint exceeds the cap); the paced chain completes all 90 with zero rejections and 201,000 ms of added wait. A retry-only chain with 1,550 ms of work per hop has hints under the 20-second cap and completes 90 calls with two rejections and 27,600 ms of added wait. These are simulated, not production timings.

## Rollback

Edge functions deploy from `main` via `.github/workflows/deploy.yml`. Revert the merge commit on `main` with `git revert -m 1 <merge-sha>` and push, which redeploys `data-sync` and `data-sync-dispatch`. For an immediate rollback, deploy the previous functions from commit `7660398`:

```sh
supabase functions deploy data-sync --project-ref rvwmxbuycfbmntxkovmn && supabase functions deploy data-sync-dispatch --project-ref rvwmxbuycfbmntxkovmn
```

Vercel promote is not needed because there is no app change. If ever needed, the prior Vercel deploy is `dpl_DDBHinjwSzzhRrGn1cXsA1YrHmua`.
