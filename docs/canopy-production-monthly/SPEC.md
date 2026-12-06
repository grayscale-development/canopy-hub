# Canopy production monthly snapshot

The home chart reads stored month totals instead of aggregating `raw.production_data` on every page view.

Migration: `supabase/migrations/202612040008_canopy_production_monthly.sql`.

This ships as Canopy Hub 2.2.6, alone on top of 2.2.5. Migration `202612040008`. `data-sync` must be deployed with it. It does not vacuum, reindex, or prune. It does not change `raw.production_data` policies or the current-month summary queries. It does not change `fetchCanopyProductionSeries()` or the select list `month_key, label, funded_count, funded_volume`.

## Problem

On 4 Dec 2026, PostgREST `GET /rest/v1/canopy_production_last_12_months` (user agent `node`, the Hub server) returned 500 twice. Both were SQLSTATE `57014` (`statement_timeout`, 8s, role `authenticator`):

| When | What |
| --- | --- |
| 2026-12-04 20:47:57Z | 8089 ms, then 500. A second call in the same window took 5336 ms. |
| 2026-12-04 23:28:14Z | 8058 ms, then 500. `current_month_*` on the same page returned in 380–640 ms. |

None of these timeouts happened on 2 Dec or 3 Dec. `pg_stat_statements` for the PostgREST select, cumulative since 2026-03-19: 259 calls, mean 2140 ms, max 7632 ms, standard deviation 2527 ms.

`data.canopy_production_last_12_months` is a `security_invoker` view. It aggregated `raw.production_data` live (64,092 rows, 243 MB, about 3.8 KB per row). `funded_date` is `date`. The view compared it to `date - interval`, which is `timestamp`. That cross-type operator is not leakproof, so under RLS the plan kept only `funded_date is not null` as the index condition and then filtered every funded row (18,436 buffers, 9,294 rows removed by the filter).

Measured as `authenticated` on the current view: 82 ms warm, 2,195 ms on one run. The same aggregate with `::date` bounds put the range in the index condition: 9,203 buffers, 40 ms. The same cached plan also ran once in 4,613 ms and then in 25 ms with no other sessions. A scan of about 18k buffers per page view is the query that crosses 8s when the database stalls.

These before numbers are the 4 Dec 2026 measurements. This change did not reconnect to production to measure them again.

## Design

`data.canopy_production_monthly` stores one row per month:

| Column | Notes |
| --- | --- |
| `month_start` | `date` primary key |
| `funded_count` | `integer not null` |
| `funded_volume` | `numeric not null` |
| `refreshed_at` | `timestamptz not null` |

RLS is enabled. Authenticated may select when `(select auth.uid()) is not null`. `public` and `anon` have no privileges. Authenticated cannot insert, update, or delete. `service_role` may select and may execute the refresh. It has no table write grant. Writes happen inside the security-definer function, as the owner.

`app_private.refresh_canopy_production_monthly()` is `security definer`, `search_path = ''`. It rebuilds the last 13 months (`current_date` truncated to the month, minus 12 months, through the start of next month). Bounds are cast to `date` so both sides of the `funded_date` comparison are `date`. The window uses `current_date`, the same clock as the old view, not `America/Denver`.

The rebuild is one statement: aggregate into `next_rows`, upsert those months, delete months that are no longer in that set. Readers see the previous rows or the new rows, not an empty table. A scan error fails the statement and leaves the last good rows. A data-modifying CTE runs to completion whether or not a later clause reads it, so the statement has no extra guard. A successful refresh that sees no funded rows deletes the stored months. The view then shows 12 zeros, the same result as the old live view. The function sets `statement_timeout` locally to 120s. On PostgreSQL 15 that does not extend the authenticator's 8s timer. The indexed aggregate is what fits under that timer, and the sync hook retries a statement timeout once. The migration calls the function once before it replaces the view.

`data.refresh_canopy_production_monthly()` is the `security invoker` wrapper `data-sync` calls. Execute is `service_role` only.

`data.canopy_production_last_12_months` stays `security_invoker`. It still generates 12 months from `current_date` (this month and the 11 before it), left joins the snapshot, and zero-fills a missing month. Columns, `to_char` formats (`YYYY-MM`, `Mon YYYY`), and `order by month_start` are unchanged. Grants stay `authenticated` and `service_role`.

`supabase/functions/data-sync` schedules two refreshes from independent gates after a terminal success, before the queue handoff. Department snapshots run when the source is in `DASHBOARD_SNAPSHOT_SOURCES` and the status is success. The canopy refresh runs when `shouldRefreshCanopyProduction` is true (`production_data` and `success`, and the run is not a continuation), including when that source is not in the dashboard set. `syncRefreshTasks` returns both, one, or neither. When any run, they share one `Promise.all` and one `waitUntil` (or `await` when `waitUntil` is missing). A canopy failure does not skip the department refresh, and the reverse. Failed and partial syncs still take the existing `sync_failed` alert path and do not refresh.

`refreshCanopyProductionMonthly` wraps `rpc("refresh_canopy_production_monthly")` in `retryOnceOnTimeout`, the same pattern as the department snapshot refresh and the employee-context refresh. The callback returns the original PostgREST error (`message` and `code`) so `isStatementTimeout` can see `57014`. A second timeout is logged and may insert a `refresh_failed` hub alert. It does not change the sync status. The employee-context refresh from 2.2.5 stays after the queue handoff and is unchanged.

## Rollback

Runnable script: `docs/canopy-production-monthly/ROLLBACK.sql`.

1. `create or replace view` with the previous definition, verbatim.
2. Set `security_invoker` and grant select to `authenticated` and `service_role` again (the grants from `202610130001_security_hardening.sql`). `create or replace` keeps the view body exact; those two statements put the privileges back if the replace cleared them.
3. Clear the view comment (`comment on view data.canopy_production_last_12_months is null`). Earlier migrations did not set one.
4. Drop `data.refresh_canopy_production_monthly()`, `app_private.refresh_canopy_production_monthly()`, and `data.canopy_production_monthly`.

`raw.production_data` is not modified. Reverting this pull request before the migration is applied is a complete rollback. `vercel rollback` does nothing until the commit has been deployed. After deploy, the view columns are unchanged, so either the SQL rollback or an app rollback can land on its own.

## Verification in this change

- PGlite: the new view matches the old definition row for row, including a month with no fundings and rows on the month boundary. The 13th stored month is not in the view. Refresh is idempotent. A forced write failure leaves the previous row. A successful refresh with no funded rows leaves 12 zero months. Anon cannot select or refresh. Authenticated can select the view and the table and cannot write or refresh, and cannot execute `app_private.refresh_canopy_production_monthly()`. `service_role` can refresh. That private function's `pg_proc.proconfig` contains `search_path=`. `ROLLBACK.sql`, run on a copy of the fixture, restores the old 12-row view, drops the table and both functions, and clears the view comment.
- Deno: `syncRefreshTasks` returns the canopy refresh for a successful `production_data` sync even when that source is absent from the dashboard set. The helper retries a `57014` result once and does not alert when the retry works. A second timeout is logged and alerted and does not reject. A non-timeout error is not retried. A thrown refresh or alert failure does not reject. These tests do not read files.
- Vitest reads `data-sync` and checks that the canopy call sits in the `syncRefreshTasks` block, outside `DASHBOARD_SNAPSHOT_SOURCES.has`, and before the queue handoff. The employee-context refresh stays after that handoff.
- Throwaway Postgres (not the shared local stack): `EXPLAIN (ANALYZE, BUFFERS)` of `select month_key, label, funded_count, funded_volume from data.canopy_production_last_12_months` as `authenticated`, 20 runs before and after, 64,092 rows. Before: p50 69.567 ms, p95 74.073 ms, 32,046 buffers. After: p50 0.150 ms, p95 0.162 ms, 4 buffers. The same numbers are in `MEASUREMENTS.md`. A read-only production totals check on 4 Dec 2026 (6:01 PM America/Phoenix) found zero differences for all 12 months.

## Post-merge verification

Not done here. This pull request does not deploy and does not write to staging or production.

After the migration is applied and `data-sync` is deployed:

1. Load the home dashboard and `/reports/canopy-production-last-12-months` 20 times. Edge logs for `/rest/v1/canopy_production_last_12_months` should show no 5xx.
2. Compare the 12 month totals to a one-off aggregate of `raw.production_data` with `::date` bounds. The diff should be zero until the next funded loan lands after the snapshot.
3. After the next successful `production_data` sync, `refreshed_at` on `data.canopy_production_monthly` should be newer than that sync's start.
