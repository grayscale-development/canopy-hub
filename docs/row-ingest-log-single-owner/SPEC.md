# Row ingest log cleanup owner

## Problem

On December 6, 2026, the retention cleanup and dedicated prune ran together and deadlocked while deleting old `raw.row_ingest_log` rows. The retention run failed for `row_ingest_log_90d`.

## Change and safety

The migration disables only `row_ingest_log_90d` for `raw.run_retention_cleanup`. The row remains in `raw.retention_policies` so `raw.prune_row_ingest_log`, run by cron `row_ingest_log_prune_daily_0230_denver`, still uses its `retention_interval`. Other policies are unchanged. Cleanup of old `raw.sync_runs` may still cascade to associated log rows.

The PGlite test applies the migration twice, checks other policies, runs the real retention cleanup, and verifies the prune uses a disabled policy's 10-day interval instead of the 14-day fallback.

## Verification

After the December 7, 2026 09:30 UTC run, check that `raw.retention_cleanup_runs` records success with no `row_ingest_log_90d` entry in `details`, and that cron job 15 (`row_ingest_log_prune_daily_0230_denver`) succeeded. Check both the run status and job history because a retention function can record a failure while its cron statement succeeds.

Check `select min(created_at) from raw.row_ingest_log;`: it should stay within about 15 days of now. The prune caps at 200,000 rows per night (100 x 2,000). Production volume was at most ~182k rows/day through 2026-12-04 and ~1k/day since ingest hashing shipped.

## Cascade

`sync_runs_180d` still cascades deletes into `row_ingest_log` via `run_id`, but only for runs older than 180 days. Log rows are written within minutes of their run, and the prune removes rows past 14 days, so the cascade finds no log rows unless the prune is ~166 days behind. A production check on 2026-12-06 found 0 log rows on runs older than 30 days. No lock added.

## Rollback

Re-enabling the policy restores the competing direct cleanup and its deadlock risk:

```sql
update raw.retention_policies set is_enabled = true where policy_key = 'row_ingest_log_90d';
```
