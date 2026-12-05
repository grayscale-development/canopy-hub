# Second review result

Status: fixed locally; no commit. Base `7660398`, reviewed commit `5e39a63`.

## Findings

| Severity | Location | Finding and resolution |
| --- | --- | --- |
| HIGH | `supabase/functions/_shared/sync-retry.ts:133` | Retrying a 5xx or network failure can duplicate a live continuation. Fixed: only trace-rate-limit exceptions and HTTP 429 are retried; a non-429 status overrides rate-like response text. |
| HIGH | `supabase/functions/data-sync-dispatch/index.ts:220` | An ambiguous failed dispatch start could advance the queue while the first chain was already running. Fixed: ambiguous failures stop; known rejections can advance. The existing watchdog may recover an unstarted tail. |
| HIGH | `supabase/functions/data-sync-dispatch/index.ts:179` | The chain omitted calls already consumed by dispatch. Fixed: include recorded dispatch timestamps on every start and fallback. |
| MEDIUM | `supabase/functions/_shared/sync-retry.ts:31` | Expanding the non-retryable 4xx set changed chunk-retry behavior. Fixed: restore the original set. |
| MEDIUM | `supabase/functions/_shared/trace-budget.ts:6` | Untrusted history was processed without an input-size bound and could retain future skew. Fixed: reject oversized arrays, filter invalid/expired/far-future values and clamp small future skew. Sanitized history replaces the untrusted field in run metadata. |
| MEDIUM | `supabase/functions/_shared/sync-internal-call.ts:35` | Pacing was capped per attempt, not across retries. Fixed: a POST's cumulative pacing sleep is capped at 62 seconds; it fails rather than sending early. Retry sleep is separately capped at 20 seconds. |
| MEDIUM | `supabase/functions/data-sync/index.ts:926` | A failed status update prevented the dashboard-source failure alert from being attempted. Fixed: attempt update and alert independently, then hand off exactly once. |
| MEDIUM | `supabase/functions/_shared/trace-budget_test.ts:137` | The original simulation did not cover the supplied workload or token bucket. Fixed: model all 183 hops and seven dispatch calls under both models. |
| MEDIUM | `supabase/functions/_shared/sync-retry.ts:1` | Several committed files had mixed line endings. Fixed: changed files use LF and the plain and CR-ignoring diffs match. |

Remaining limitations: an old-version hop drops history; a light source that unexpectedly continues while other light starts are still in flight cannot know about the later starts. Both can encounter rate limits. The paid Edge wall-clock limit also includes processing and other existing retries; continuation and fallback have separate pacing/retry budgets. Actual status/alert writes cannot be guaranteed when their backing service fails. New pacing/retry logs contain timing and attempt counts, not headers or credentials.

## Files changed

- `data-sync/index.ts`: forward sanitized history, bound stored metadata, and attempt continuation failure reporting independently.
- `data-sync-dispatch/index.ts`: record dispatch calls and stop ambiguous failed starts.
- `_shared/sync-dispatch.ts` and `_shared/sync-dispatch_test.ts`: rejection classification and tests.
- `_shared/sync-handoff.ts` and `_shared/sync-handoff_test.ts`: independent failure-report attempts and exactly-once handoff tests.
- `_shared/sync-internal-call.ts` and `_shared/sync-internal-call_test.ts`: cumulative pacing cap, safe retries, and history aliasing tests.
- `_shared/sync-retry.ts` and `_shared/sync-retry_test.ts`: rate-limit-only internal retries and original chunk status classification.
- `_shared/trace-budget.ts` and `_shared/trace-budget_test.ts`: bounded history, dispatch snapshots, mixed-version test, and simulation.
- `_shared/run-tests-sequential.ts`: offline fallback runner for the sandbox's broken Deno test pipe.
- `SPEC.md`: behavior, limits, simulation, and unchanged rollback instructions. `result.md`: this report.

## Verification

All commands below used Deno `C:\Users\ZachBrown\.deno\bin\deno.exe`, `DENO_NO_UPDATE_CHECK=1`, and a temporary `DENO_DIR` inside `supabase/functions/.deno-test-cache`. Automatic approval review rejected removal of that cache as blocked by policy; it remains untracked.

- `deno test --no-check --allow-env supabase/functions`: failed before executing tests; the sandbox denied the Windows test-runner named pipe.
- Sequentially, `deno test --cached-only --no-check --allow-env <each supabase/functions/_shared/*_test.ts>`: all 12 files failed before executing tests with the same pipe error.
- `deno run --cached-only --no-check --allow-env --allow-read=supabase/functions supabase/functions/_shared/run-tests-sequential.ts`: **86 passed, 0 failed**. This runs test bodies serially without Deno's test sanitizers or network access.
- `deno check --cached-only supabase/functions/_shared/sync-dispatch.ts supabase/functions/_shared/sync-dispatch_test.ts supabase/functions/_shared/sync-handoff.ts supabase/functions/_shared/sync-handoff_test.ts supabase/functions/_shared/sync-internal-call.ts supabase/functions/_shared/sync-internal-call_test.ts supabase/functions/_shared/sync-retry.ts supabase/functions/_shared/sync-retry_test.ts supabase/functions/_shared/trace-budget.ts supabase/functions/_shared/trace-budget_test.ts supabase/functions/_shared/run-tests-sequential.ts`: passed, 11 files.
- `deno lint supabase/functions/_shared/sync-dispatch.ts supabase/functions/_shared/sync-dispatch_test.ts supabase/functions/_shared/sync-handoff.ts supabase/functions/_shared/sync-handoff_test.ts supabase/functions/_shared/sync-internal-call.ts supabase/functions/_shared/sync-internal-call_test.ts supabase/functions/_shared/sync-retry.ts supabase/functions/_shared/sync-retry_test.ts supabase/functions/_shared/trace-budget.ts supabase/functions/_shared/trace-budget_test.ts supabase/functions/data-sync-dispatch/index.ts supabase/functions/data-sync/index.ts`: failed with 49 `require-await` and `no-explicit-any` findings, including existing code and the repo's existing async test style.
- `deno lint --rules-exclude=require-await,no-explicit-any supabase/functions/_shared/sync-dispatch.ts supabase/functions/_shared/sync-dispatch_test.ts supabase/functions/_shared/sync-handoff.ts supabase/functions/_shared/sync-handoff_test.ts supabase/functions/_shared/sync-internal-call.ts supabase/functions/_shared/sync-internal-call_test.ts supabase/functions/_shared/sync-retry.ts supabase/functions/_shared/sync-retry_test.ts supabase/functions/_shared/trace-budget.ts supabase/functions/_shared/trace-budget_test.ts supabase/functions/_shared/run-tests-sequential.ts supabase/functions/data-sync-dispatch/index.ts supabase/functions/data-sync/index.ts`: passed, 13 files.
- `git diff --check 7660398` and byte comparison of `git diff 7660398` with `git diff --ignore-cr-at-eol 7660398`: passed; all 15 changed/new source and report files are LF-only. The untracked generated cache is excluded.

## Simulation

Seven simultaneous dispatch calls precede 183 chain hops. Per-source counts and total durations are the supplied production totals; individual durations are a stress assumption, not measured production hops. The hypothetical unthrottled full chain takes 786,200 ms.

| Limiter | Old | Retry only | Pacing + retry |
| --- | --- | --- | --- |
| Fixed 30/60 s | fails after 23 hops; 1 rejection; 12,000 ms elapsed | fails after 23; 1 rejection; 0 ms wait; 12,000 ms elapsed | completes 183; 0 rejections; 175,717 ms wait; 961,917 ms elapsed |
| Bucket 30, refill 0.5/s | fails after 30 hops; 1 rejection; 15,500 ms elapsed | completes 183; 2 rejections; 2,301 ms wait; 788,501 ms elapsed | completes 183; 0 rejections; 175,717 ms wait; 961,917 ms elapsed |

The modeled paced chain adds 175,717 ms over the hypothetical unthrottled full chain. Exact assumptions and rollback commands are in `SPEC.md`.
