# Wiki alerts scan measurements

Measured 4 Dec 2026 on this Mac from `/tmp/wt-alerts-scan`. No network, no Supabase cloud, no Vercel. The command is not part of `pnpm test`:

```bash
corepack pnpm exec vitest run --config vitest.measure.config.ts tests/measure/wiki-alert-scan.measure.test.ts
```

## Fixture

130 non-archived pages, one current revision each, four text blocks per page (about 80 words each). 100 pages form 50 overlap pairs. The other 30 pages are unique. Duplicate detection is the real `detectWikiDuplicates` with a shared corpus. Embeddings are stubbed. Recommendation calls are mocked and sleep. They do not call OpenAI.

Injected delay is deterministic (`Math.imul` seed in the measure test):

- duplicate-detection reads (`wiki_nodes`, `wiki_page_revisions`): 150–400 ms
- each recommendation: 1000–3000 ms

## Old path

Not executed. The pre-fix scan called `detectWikiDuplicates` once per page, and that function reloaded every revision. With the old revision batch of 100 ids:

- 1 id query + 2 detail queries + 2 revision queries + 1 blocks read = 6 queries per page
- 6 × 130 = 780 database round trips
- 50 recommendation calls

Summing one draw per call from the ranges above is 315,712 ms. The platform kills the function at 300,000 ms, before `saveScanState`.

## New path

Real `scanWikiAlerts` against an in-memory client. The production budget is 240,000 ms. Revision reads use batches of 20.

| | Old path | New path |
| --- | ---: | ---: |
| Detection database round trips | 780 | 12 (5 `wiki_nodes` + 7 `wiki_page_revisions`) |
| Injected database sleep | 214,602 ms | 3,391 ms |
| Recommendation calls | 50 | 50 |
| Injected recommendation sleep | 101,110 ms | 99,110 ms |
| Wall clock | 315,712 ms projected | 150,695 ms measured |
| Invocations to finish a cold pass | killed at 300 s, no cursor | 1 |
| `last_success_at` | not set | set |
| Open alerts | — | 50 unique pairs |
| Next scheduled run | full scan again | 634 ms, `skipped: unchanged`, still 50 alerts |

The 150,695 ms includes 48,194 ms of in-process comparison after the injected sleeps. That is inside the 250,000 ms target and inside the 240,000 ms budget, so this fixture finishes in one invocation.

A wiki that does not fit in 240 s saves a cursor and resumes. `tests/unit/wiki-alert-scan-resume.test.ts` (part of `pnpm test`) uses fake timers: the first call processes one page and returns `resume: true`, the second finishes the other pages, and a later full scan updates the same four alerts without inserting a fifth. A recommendation that never resolves falls back after 8 s and the run still completes (`tests/unit/wiki-alert-scan.test.ts`).

The 15:30 UTC cron is the backup when the process is killed after the cursor save and before the in-request follow-up runs. This fixture did not need it.

## Post-review re-run

Re-ran 4 Dec 2026 on `/tmp/wt-release-225` after the reviewed alerts scan was merged into release 2.2.5. Same command, same fixture, no network. The timed path is still batches of 20 and a 240 s budget.

```text
[wiki-alerts-scan-measure] {"oldPathMs":315712,"oldDbMs":214602,"oldOpenaiMs":101110,"invocations":1,"durationsMs":[148399],"coldNodeCalls":5,"coldRevisionCalls":7,"coldDbSleepMs":3391,"coldOpenaiSleepMs":99110,"openaiCalls":50,"incrementalMs":634,"alerts":50}
```

| | Old path | New path |
| --- | ---: | ---: |
| Detection database round trips | 780 | 12 (5 `wiki_nodes` + 7 `wiki_page_revisions`) |
| Injected database sleep | 214,602 ms | 3,391 ms |
| Recommendation calls | 50 | 50 |
| Injected recommendation sleep | 101,110 ms | 99,110 ms |
| Wall clock | 315,712 ms projected | 148,399 ms measured |
| Invocations to finish a cold pass | killed at 300 s, no cursor | 1 |
| `last_success_at` | not set | set |
| Open alerts | — | 50 unique pairs |
| Next scheduled run | full scan again | 634 ms, `skipped: unchanged`, still 50 alerts |

The 148,399 ms includes 45,898 ms of in-process comparison after the injected sleeps (148,399 − 3,391 − 99,110). That is inside the 250,000 ms target and inside the 240,000 ms budget, so this fixture still finishes in one invocation. The scan's own log line reported `durationMs` 148,395 for that pass. Vitest reported the file passed (1 test).
