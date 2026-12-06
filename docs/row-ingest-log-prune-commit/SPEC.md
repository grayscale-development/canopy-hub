# Row ingest log prune commit

## Problem

The nightly `row_ingest_log_prune_daily_0230_denver` pg_cron job calls `raw.prune_row_ingest_log(2000, 100)`. Its 09:30 UTC invocation reaches 02:30 Denver and fails before pruning.

## Root cause

PostgreSQL does not permit transaction control in a procedure with a `SET` clause. The cron procedure set `search_path = ''` and then committed each batch. The 08:30 UTC invocation returned through the Denver-hour guard, so it did not expose the failure.

## Change

`raw.prune_row_ingest_log_batches` now owns the capped delete loop and commits each batch without a procedure `SET` clause. `raw.prune_row_ingest_log` remains the Denver-hour cron wrapper and delegates to it. Both procedures are security invoker, have no `proconfig`, revoke public, anon, and authenticated execution, and grant execution to `service_role`. The batch function keeps its existing pinned search path because functions do not commit.

## Test evidence

The targeted check is:

```
corepack pnpm exec vitest run tests/unit/department-dashboard-snapshot-sql.test.ts tests/security/supabase-security-config.test.ts
```

On Linux (Dec 5, 2026) this passed: 3 files, 28 tests, together with
`tests/security/supabase-hardening.test.ts`.
The PGlite coverage applies this
migration twice on a fresh database after `202612030002`, verifies both
procedures have `proconfig` `NULL`, checks committed pruning, the one-batch cap,
and the missing-policy 14-day fallback. It also proves a procedure with
`SET search_path = ''` cannot commit.

`corepack pnpm lint` passed with 16 warnings and no errors; none was in a file
changed here.
`corepack pnpm typecheck` passed.

## Security advisor

Supabase advisor lint `function_search_path_mutable` is accepted only for the
two `raw` prune procedures. They cannot set `search_path` because they commit;
they are security invoker, executable only by `service_role`, and all referenced
objects are schema-qualified. Any other finding, including the same lint for a
different function, still blocks deployment.

## Production verification plan

After deploy, run `call raw.prune_row_ingest_log_batches(500, 1);` through SQL to prove a committed batch with a tiny delete. Leave the backlog of about 42.8k rows past cutoff for the 09:30 UTC / 2:30 AM Denver cron; do not run a daytime vacuum.

## Rollback

```sql
-- restore the prior (failing) state for the cron path
alter procedure raw.prune_row_ingest_log(integer, integer) set search_path = '';

-- or stop the job
select cron.unschedule('row_ingest_log_prune_daily_0230_denver');

-- full restore of the old body: re-run the procedure block (create or replace
-- procedure raw.prune_row_ingest_log ... through its grant) from
-- 202612030002, then:
drop procedure if exists raw.prune_row_ingest_log_batches(integer, integer);
```

If rolling back with `alter procedure ... set search_path = ''`, the security
advisor allowlist entry is harmless.

No app code changes. If a Vercel rollback is ever needed, the production deploy from just before this merge is `dpl_wMfW1nv4jB8ZPou7eQcyPUXDuyDz` (main f377520).
