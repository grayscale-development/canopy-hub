# Morning data-sync serialization

The 06:00 America/Phoenix data sync must finish the large reports one at a time, retry brief Postgres slowdowns, and still leave room for the 07:00 dashboard snapshot cron.

This document is the design. Code that follows it lives on `fix/sync-serialize`. Nothing here connects to staging or production, sends a message, or touches other worktrees.

## Problem

`data-sync-dispatch` starts every enabled `source_configs` row. `DISPATCH_CONCURRENCY` (default 2) only bounds that first wave. Each `data-sync` invocation processes `QLIK_MAX_ROWS_PER_RUN` (default 1,000) rows and fire-and-forgets `continueRun` for the rest. After the first chunk of each source returns, every heavy source writes at once.

Production is a Supabase Micro (1 GB RAM, 87 Mbps baseline disk). Postgres logs from 4 Dec 2026 show disk saturation 06:01–06:06: a trivial query took 11 s, a checkpoint took 269 s, and statements exceeded the authenticator `statement_timeout` of 8 s.

Measured failures that morning:

| Source | Where it died | Notes |
| --- | --- | --- |
| `production_data` | raw table upsert, 100-row chunk | Timed out after 3,000 rows |
| `underwriting_events` | `raw.load_source_record_hashes`, 500 keys | Timed out after 4,000 rows |
| `specialist_points_old` | hash lookup | Timed out on the first chunk |
| `processing_events` | default dashboard snapshot refresh | Hit 10 s after the sync itself |

Duplicate indexes on the moved `raw.*` tables (the pre-cutover `idx_production_data_*` names alongside `idx_raw_production_data_*`) were dropped in production by hand. They are not in the migration history as drops.

Phoenix does not observe DST (`America/Phoenix` is UTC−7 year-round). The existing 06:00 job uses Denver hour 6, which is 06:00 Phoenix in winter and 05:00 Phoenix in summer. This work does not change that job.

## What stays the same

- Manual Run from Settings → Data syncs posts `{ sourceConfigId, startAt: 0 }` with no `queue`. Continuations of that run carry no queue. Other sources are not started.
- Light sources keep the existing dispatcher concurrency.
- `continueRun` stays fire-and-forget (`EdgeRuntime.waitUntil` when present).
- A `row_ingest_log` insert that still fails after retries is logged and the sync continues. It does not mark the run failed and does not undo the upsert.
- Snapshot refresh errors do not change sync status (already true).
- The 06:00 `data_sync_dispatch_daily_0600_denver` job is unchanged.
- The 07:00 / 08:00 Phoenix snapshot crons and the 09:00 cutoff alert are unchanged.
- No mail, Slack, or other outbound message is added.

## Design

### Light vs heavy

The light set is closed:

`branches`, `divisions`, `employees`, `corporate_turn_times`, `processing_assistant_orgs`, `underwriting_orgs`

Every other enabled `source_key` is heavy, including unknown future keys. The known heavy set today is `production_data`, `processing_events`, `underwriting_events`, `specialist_points_new`, `specialist_points_old`, `file_quality_data`.

### Morning dispatch (default mode)

1. Load enabled `source_configs`, same query as today.
2. Partition into light and heavy.
3. Start light sources with the existing `DISPATCH_CONCURRENCY` worker pool. Body is `{ sourceConfigId, startAt: 0 }` (no `queue`).
4. Order heavy sources as: `production_data`, `processing_events`, `underwriting_events`, then any remaining heavy keys alphabetically.
5. Start **only** the first heavy source. Body is `{ sourceConfigId, startAt: 0, queue: remainingHeavyIds }`. `queue` is the remaining heavy `source_configs.id` values in that order.
6. If that initial POST is not 2xx, the dispatcher starts the next heavy source with the rest of the queue. A 2xx means a run exists; later failure is `data-sync`’s hand-off, not the dispatcher’s.

The dispatcher still returns after the first chunk of each started source. It does not wait for the heavy chain.

### Queue on `data-sync`

`queue` is an optional `string[]` of `source_configs.id` values.

Validation, before a run is created:

- Omitted, `null`, or `[]` is empty (manual / light / last in chain).
- Must be an array.
- Each entry must be a canonical UUID (`8-4-4-4-12` hex).
- Length cap 50. Longer is 400.

`continueRun` copies the same `queue` into the continuation body. Manual runs never send it.

### Hand-off

When a run reaches a **terminal** status (`success`, `partial`, or `failed`) and `queue` is non-empty, `data-sync` POSTs itself for the next id with the rest of the queue:

```
{ sourceConfigId: queue[0], startAt: 0, queue: queue.slice(1) }
```

Same internal bearer as `continueRun`. No `runId` (new run).

Terminal includes:

- Happy path that is not `shouldContinue` (`success` or `partial`).
- `continueRun`’s `.catch` after it marks the run `failed`.
- The outer `catch` after it persists `failed`.

`status = running` (a continuation is coming) does not hand off.

Guarantees:

- Exactly once per invocation. A closed-over flag. A second call is a no-op.
- Errors from the next POST are logged and swallowed. They must not enter the current run’s error path or change its status.
- The hand-off is logged (`info` on success, `error` on failure) with `fromSourceKey`, `nextSourceConfigId`, `remainingQueueLength`, and `runId`.

### Watchdog

Migration adds `data_sync_dispatch_watchdog_0645_phoenix`:

- Schedule `45 13 * * *` (06:45 America/Phoenix year-round).
- Guarded like existing cron migrations: no-op when `cron` is missing; unschedule-if-exists then schedule.
- Same vault-secret `net.http_post` pattern as `data_sync_dispatch_daily_0600_denver`.
- Body `{"mode":"watchdog"}`.
- The SQL also runs only when `extract(hour from (now() at time zone 'America/Phoenix')) = 6`, matching the 06:00 job’s hour guard.

The 06:00 job is not edited.

Watchdog mode in `data-sync-dispatch`:

1. Load enabled sources as usual.
2. Load today’s `raw.sync_runs` whose `started_at` falls on the current `America/Denver` calendar date (same zone the 06:00 job uses).
3. Skip a source that already has a run today with status `running` or `success`. `failed` and `partial` are retried. No row today is retried.
4. Remaining sources are one serialized chain: heavy-priority keys first (`production_data`, `processing_events`, `underwriting_events`), then every other remaining key alphabetically, including lights. Start the first with `queue` set to the rest. No parallel light wave.
5. If nothing remains, return `{ totalDispatched: 0, mode: "watchdog" }` without posting.

Unknown `mode` is 400. Omitted `mode` is the 06:00 path.

### Chunk retries

Three write/read loops retry transient failures:

| Loop | Chunk size | On exhaustion |
| --- | --- | --- |
| Raw table upsert | `TARGET_UPSERT_CHUNK_SIZE` (100) | Fail the run |
| `load_source_record_hashes` | 500 keys | Fail the run |
| `row_ingest_log` insert | 100 | Log and continue the run |

Transient:

- Postgres `57014` or a message containing `statement timeout` (including `canceling statement due to statement timeout`).
- HTTP 429 and 5xx.
- Network / fetch failures (`TypeError`, failed to fetch, connection reset).

Not retried: constraint violations (`23505`, `23503`, `23514`, …), 4xx other than 429, malformed rows, missing tables.

Backoff for transient errors: 1 s, 3 s, 7 s, each plus jitter of ±20%. Sleep and `Math.random` are injectable for tests.

After a **second statement timeout** on the same chunk, split the chunk in half and process the halves the same way, recursively, until the piece has fewer than 10 rows/keys, then fail that piece. Split is timeout-only. 429 / 5xx / network keep the chunk whole and use the backoff list.

Bound so one continuation stays inside the hosted edge wall clock (150 s):

- Keep `QLIK_MAX_ROWS_PER_RUN` at 1,000. Cutting it would lengthen the serialized morning chain and push it into the 07:00 snapshot cron. Serialization is the primary fix; retries cover brief slowdowns.
- Cap timeout-driven split depth at two splits from the original chunk (100 → 50 → 25; min 10).
- Cap timeout attempts on one original chunk (including its split pieces) at 6.
- Cap extra sleep on one original chunk at 20 s.

A continuation that still times out on every statement after those bounds fails that run; the hand-off starts the next queued source.

### Snapshot refresh

After a successful terminal sync of `production_data`, `processing_events`, or `underwriting_events`, the default snapshot refresh is unchanged except: if the RPC fails with a statement timeout, wait 2 s and retry once. A second failure is logged as `refresh_failed` and the sync stays `success`.

### Duplicate indexes

`supabase/migrations/202612040001_sync_serialize.sql` (auto-applies on merge) runs `drop index if exists` for these twelve names in `raw`:

- `idx_production_data_branch_id`
- `idx_production_data_division_id`
- `idx_production_data_funded_date`
- `idx_production_data_loan_number`
- `idx_production_data_loan_officer_id`
- `idx_production_data_processor_id`
- `idx_production_data_underwriter_id`
- `idx_file_quality_data_branch_id`
- `idx_file_quality_data_division_id`
- `idx_file_quality_data_loan_number`
- `idx_specialist_points_old_event_date`
- `idx_specialist_points_old_user_event`

The `idx_raw_*` copies stay. Nothing in app or SQL code should reference the dropped names except the original `CREATE INDEX` migrations. The drop is idempotent (already gone in production).

The same file creates the watchdog cron. Additive otherwise. No vacuum, reindex, or truncate.

## Timing (worst case vs 07:00 snapshot)

Hosted `data-sync` wall clock is 150 s per invocation. Snapshot crons fire at 14:00 and 15:00 UTC (07:00 and 08:00 Phoenix) and take up to 15 minutes each.

Steady state, after hashes ignore payload/day-count churn, most rows skip:

| Source | Rows (measured or estimated) | Continuations at 1,000 | Seconds if 12 s each |
| --- | --- | --- | --- |
| `production_data` | 63,928 measured | 64 | 13 min |
| `processing_events` | 18,715 measured | 19 | 4 min |
| `underwriting_events` | 44,631 measured | 45 | 9 min |
| `file_quality_data` + both specialist feeds | ~110k estimated | ~110 | 22 min |
| Light six, parallel at 06:00 | small | 1 each | overlap with first heavy |

Heavy chain ≈ 48 minutes. Winter start 06:00 Phoenix → ~06:48. Watchdog at 06:45 may see the last heavies still `running` and will leave those alone. 07:00 snapshot should see production, processing, and underwriting already terminal. 08:00 is the fallback.

First full rewrite (every row updates) is slower: ~50 s per continuation if disk is healthy, ~3 hours if it is not. That pass is from the snapshot hash change, not this work. Retries exist so that pass can finish instead of dying at 3,000 rows. The 08:00 snapshot still runs.

Summer: 06:00 Denver is 05:00 Phoenix, so the chain has an extra hour before 07:00 Phoenix.

## Rollback

1. Redeploy the previous `data-sync` and `data-sync-dispatch`. Manual and 06:00 dispatch return to starting every source up to `DISPATCH_CONCURRENCY`; `queue` in a body is ignored by the old function.
2. `select cron.unschedule(jobid) from cron.job where jobname = 'data_sync_dispatch_watchdog_0645_phoenix';`
3. Do not recreate the dropped duplicate indexes. They are unused copies.

## Tests

Deno tests (`pnpm test:functions`), helpers in `supabase/functions/_shared` so `Deno.serve` is not imported.

- Queue parse: valid UUIDs, empty, omitted; reject non-UUID, non-array, length > 50.
- Heavy/light partition; unknown key is heavy; heavy order is production, processing, underwriting, then alpha.
- Dispatch plan: lights concurrent with empty queue; only first heavy carries the rest; initial POST failure advances the chain.
- Watchdog: skip `running` and `success` today (Denver date); retry `failed` / `partial` / missing; remaining sources one chain in watchdog order.
- Hand-off on success, partial, `continueRun` failure, and outer catch; exactly once even if invoked twice; empty queue does nothing; thrown POST does not propagate.
- Retry: timeout / 429 / 5xx / network retry with injectable sleep (1, 3, 7 ± jitter); constraint / 400 not retried.
- Second timeout splits; halves run; pieces under 10 fail; split does not apply to 429.

Throwaway Postgres (port 55433, `public.ecr.aws/supabase/postgres:17.6.1.167` when available): apply all migrations, apply `202612040001_sync_serialize.sql` a second time, assert the watchdog job exists and the 06:00 job still exists, then remove the container. Never `canopy-hub-sync`.
