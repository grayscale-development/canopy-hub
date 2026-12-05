# Employee directory timeouts

The People page, employee-linked Milo answers, and the Milo employee index read `data.employee_directory_rows`. That view recomputes each person's latest division and branch from every production loan on every request, and Postgres cancels it at 8 seconds.

This document is the design. Code that follows it lives on `fix/employee-directory`. Nothing here connects to staging or production, sends a message, or touches other worktrees.

Issue [#251](https://github.com/grayscale-development/canopy-hub/issues/251) reports the same employee fetch capped at 1,000 rows, plus a 300 second Milo index run, a status table capped at 1,000 `knowledge_sources` rows, and an uncaught settings-panel error. This branch fixes the directory statement timeout and the employee-list cap. It does not change the knowledge-index status route, split the index action, or catch the panel error.

## Problem

`fetchEmployeeDirectoryRows()` in `lib/hub-data.ts` selects `data.employee_directory_rows` in one PostgREST call and does not page. Callers:

- `app/people/page.tsx` renders `EmployeeDirectoryTable` (name, job title, email, mobile phone, division, branch).
- `lib/wiki-ai.ts` indexes every employee for Milo and answers employee questions from the same rows.
- `app/employee/[employeeId]/page.tsx` does not use this list. It calls `fetchEmployeeProfileById()`, which reads one `data.employees` row, including `raw_payload`.

Signed-in reads go through PostgREST as `authenticated`. `authenticator` and `authenticated` use `statement_timeout = 8s`.

## Measured facts (read-only, 4 Dec 2026)

These numbers are the production measurements supplied with the task. This work did not reconnect to measure them again.

| Fact | Value |
| --- | --- |
| Failing request | `GET /rest/v1/employee_directory_rows?select=user_id,user_name,user_email,default_role,raw_payload,context_division_id,...` |
| Edge log | HTTP 500 at 2026-12-03 23:31Z, 2026-12-04 18:07Z, and 2026-12-04 21:33Z |
| Postgres error | `canceling statement due to statement timeout` |
| `EXPLAIN ANALYZE` of that select | 7,938 ms, 1,028 rows, 909 temp blocks written (sort spill) |
| `raw.production_data` | 64,092 rows |
| `data.employee_directory_rows` | 1,028 rows |
| Statement timeout | `authenticated` / `authenticator` = 8 s |
| Production server | PostgreSQL 17. The follow-up timings are in `MEASUREMENTS.md`. |
| PostgREST page | Default max rows is 1,000, so an unpaged select drops employees past the first page |

The view definition in production (`pg_get_viewdef`) matches `supabase/migrations/202607270001_source_neutral_data_sync_refactor.sql`. `202610130001_security_hardening.sql` set `security_invoker = true` on data-schema views and granted `select` to `authenticated` and `service_role` (revoked from `public` and `anon`).

## Root cause

`latest_context` unnests `loan_officer_id`, `processor_id`, `underwriter_id`, `closer_id`, and `funder_id` on every `raw.production_data` row (about 320,000 role rows) and `DISTINCT ON (user_id)` sorts them on every request. With Supabase `work_mem` in the 2–4 MB range the sort spills to disk and misses the 8 second cap.

The list select also asks for `raw_payload` for every employee. The timeout above is the sort, not the payload. The payload still does not belong on the list request: the only list fields that are not already columns are a few text fallbacks, and mobile phone exists only in the payload.

## What stays the same

- View columns, order, and types stay: `user_id`, `user_name`, `user_email`, `default_role`, `raw_payload`, `context_division_id`, `context_division_name`, `context_branch_id`, `context_branch_name`.
- Latest context ordering stays `context_ts desc nulls last`, `last_synced_at desc nulls last`, `external_row_key desc`. `context_ts` stays `coalesce(funded_date::timestamptz, closed_date::timestamptz, last_synced_at)`.
- Employee dedupe, division lookup, and branch lookup stay in the view. They are small `DISTINCT ON` scans, not the production unnest.
- The view stays `security_invoker`. Grants stay `select` for `authenticated` and `service_role`, nothing for `anon` or `public`.
- A failed or partial `production_data` sync does not change the cached context. Readers keep the last good rows.
- `fetchEmployeeProfileById()` still reads one employee's `raw_payload` for phone, LOS id, and photo.
- No version bump and no release notes. Release 2.2.5 is a separate step.
- No mail, Slack, or other outbound message.

## Design

### Cache table

`raw.employee_latest_context`

| Column | Notes |
| --- | --- |
| `user_id text primary key` | Trimmed role id from production. Not limited to rows in `raw.employees`. The view still starts from employees and left joins. |
| `division_id text` | Latest trimmed division, nullable |
| `branch_id text` | Latest trimmed branch, nullable |
| `context_ts timestamptz` | The winning `context_ts`, nullable |
| `refreshed_at timestamptz not null default now()` | When this row was written |

RLS is enabled. `public`, `anon`, and `authenticated` get no write grant and no insert, update, or delete policy. `service_role` gets full table grant so the definer owner and the service role can maintain it. `authenticated` gets `select` plus a `report_read_authenticated` policy (`auth.uid() is not null`), the same shape as the other `raw` tables a `security_invoker` view reads. Without that grant the People page cannot read the view. The app still queries `data.employee_directory_rows`, not this table. Direct reads expose only the same user, division, and branch ids the view already returns.

### Refresh

`app_private.refresh_employee_latest_context()` is `security definer`, `search_path = ''`, `work_mem = 64MB`. The body runs `set_config('statement_timeout', '10min', true)`.

A function `SET` or `set_config` does not extend the authenticator's 8 second timer (checked for the dashboard snapshot on PostgreSQL 15.8). Production is PostgreSQL 17 and the same 8 second cap is what the API call has to fit. The read-only production refresh finished in about 600 ms. `work_mem = 64MB` keeps the role sort in memory. The cold production plan spilled about 7.2 MB. The migration itself runs as the migration role, which is not under the 8 second authenticator cap, and populates the table once.

The function recomputes every user from `raw.production_data` with the same `DISTINCT ON` ordering as today's `latest_context`. It then, in one statement:

1. `insert ... on conflict (user_id) do update` the new rows.
2. `delete` cached users absent from that set.

There is no `truncate`. A reader keeps the previous rows until the statement commits, then sees the new set. A second call with unchanged production data writes the same `user_id`, `division_id`, `branch_id`, and `context_ts`.

The function takes `pg_advisory_xact_lock` on `hashtextextended('raw.employee_latest_context', 481516)` before it writes. Two refreshes whose snapshots disagree can otherwise deadlock: one updates a row the other deletes. The lock is held until the caller transaction ends. The migration calls the function inside the migration transaction. Other sessions cannot see the new function until that transaction commits, so a sync does not wait on the deploy.

`data.refresh_employee_latest_context()` is a thin `security invoker` wrapper with `search_path = ''`. Execute is revoked from `public`, `anon`, and `authenticated`, and granted to `service_role` only. The definer function has the same execute grants. `authenticated` must not be able to run either one.

### View

`data.employee_directory_rows` drops the `role_context` and `latest_context` CTEs and left joins `raw.employee_latest_context` on `user_id`. Employee, division, and branch lookups stay. Column list and `order by coalesce(e.user_name, e.user_id)` stay. `security_invoker` and the grants above are set again so a replace cannot widen them.

### List read

`fetchEmployeeDirectoryRows()` pages with `.order("user_id").limit(1000)` until a short page. After the first page the next request is `.gt("user_id", lastUserId)`. `user_id` is unique in the view. The view's name sort is not unique, so it is not the page key. Offset pages are not used: an insert or delete between the two requests would repeat the boundary id or skip one person. A person inserted at or below the cursor can be absent for that one load. The function stops if the cursor does not advance. It still sorts the returned rows by display name in memory.

The list select omits `raw_payload`. People and Milo still need mobile phone, and they still use payload text when `default_role`, `user_email`, or the context columns are blank. `data.employee_directory_payload_fields(data.employee_directory_rows)` is a `security invoker` computed column (`search_path = ''`) that returns only those strings, using the same key order as `getPayloadTextValue` and ignoring non-strings. Blank keys use the same edges as JavaScript `trim()` (WhiteSpace, including the Zs separators, and LineTerminator). A whitespace-only earlier key is skipped. PostgREST exposes the function as a computed column because its argument is the view row type and `data` is an exposed schema. The function reads `raw_payload` on the row it is passed. It does not query `raw.employees` or `raw.production_data` again. Execute is granted to `authenticated` and `service_role`, not `anon`. The single-employee profile query is unchanged and still selects `raw_payload`.

### Sync hook

After a finished `production_data` sync whose status is `success`, and after `handoffIfTerminal` has posted the next source, `data-sync` calls `data.refresh_employee_latest_context` the same way it calls `refresh_department_dashboard_snapshot_default`: `retryOnceOnTimeout`, then `EdgeRuntime.waitUntil` when that exists, otherwise await. The hand-off is first so the await fallback cannot stall the 2.2.4 chain. The department snapshot refresh is unchanged and still starts before the hand-off. A refresh error is logged and recorded as `hub_alerts` kind `refresh_failed` with `source_key = production_data` and a null department (so it does not collapse into the processing or underwriting snapshot alert for that hour). The sync status stays `success`. A sync that writes no new production rows still refreshes; the replace is idempotent. Other sources do not call it. A failed or partial production sync does not call it.

## Migration

`supabase/migrations/202612040005_employee_latest_context.sql`

1. Create `raw.employee_latest_context`, enable RLS, and apply the grants and read policy above.
2. Create `app_private.payload_first_text`, `app_private.refresh_employee_latest_context`, `data.refresh_employee_latest_context`, and `data.employee_directory_payload_fields`.
3. `select app_private.refresh_employee_latest_context();`
4. `create or replace view data.employee_directory_rows` joining the cache, then restate `security_invoker` and the view grants.

The file is additive. It does not truncate, vacuum, or reindex `raw.production_data`. Replacing the view takes a brief exclusive lock on that view only.

There is no `supabase/rollbacks/` directory in this repo. The down script is `docs/employee-directory/ROLLBACK.sql`. It restores the production `pg_get_viewdef` text verbatim, restores `security_invoker` and the view grants, drops the payload and refresh functions, and drops `raw.employee_latest_context`. In the same transaction it deletes version `202612040005` from `supabase_migrations.schema_migrations` when that table exists. Reverting the app commit removes the migration file. The history delete is what lets the next `supabase db push --linked --include-all` proceed.

## Tests

| Check | Target |
| --- | --- |
| SQL | On one fixture, `except` both ways between the new view and the old definition is zero rows. Fixture covers duplicate employees, blank and whitespace role ids, null dates, tie-breaks on `last_synced_at` and `external_row_key`, division and branch duplicates, employees with no loans, and role ids with no employee. |
| SQL | Two refreshes with no data change return the same context columns. A removed loan drops that context on the next refresh and does not empty the table mid-statement. |
| SQL | `anon` and `authenticated` cannot execute either refresh function and cannot insert, update, or delete the table. `anon` cannot select it. `service_role` can execute the wrapper. |
| Vitest | `fetchEmployeeDirectoryRows` requests a second page when the first page has 1,000 rows, orders by `user_id`, passes `user_id` greater than the last id, and the select list has no `raw_payload`. A full page with no advancing cursor does not request another page. Phone and a payload job-title fallback still map onto `EmployeeDirectoryRow`. |
| Deno | The sync helper does not throw when the RPC returns an error, throws, or the alert insert throws. It does not call refresh for a non-production source, a failed run, or an unchanged-but-not-success path. A successful production run calls it. |

`corepack pnpm lint`, `typecheck`, `test`, `test:functions`, and `build` must pass. The SQL test runs under vitest against PGlite, same as the other migration unit tests.

## Measurement

Throwaway Postgres from the local `supabase/postgres` image on port 55443, removed afterward. Not the shared `canopy-hub-sync` stack.

Fixture at production size: `raw.production_data` 64,092 rows with about 1.5 KB `raw_payload` and about 1,028 distinct role ids across the five role columns (some null, some blank); `raw.employees` about 1,028 rows with payloads; a handful of divisions and branches. `shared_buffers` 128 MB. `work_mem` set to the image default if that default is 2–4 MB, otherwise 4 MB.

`EXPLAIN (ANALYZE, BUFFERS)` the PostgREST-shaped select (`user_id`, `user_name`, `user_email`, `default_role`, `raw_payload`, and the four context columns) against the old view and the new view, 20 times each. Record p50, p95, and temp blocks written. Also record `app_private.refresh_employee_latest_context()` duration.

Targets:

- New view p95 under 100 ms.
- New view temp blocks written = 0.
- Refresh duration under 8 seconds at `work_mem = 64MB` inside the function, so the PostgREST call can commit.

Numbers go in `docs/employee-directory/MEASUREMENTS.md`. The parent measures real production data separately, read-only.

## What happens on merge

`.github/workflows/deploy.yml` runs `supabase db push --linked --include-all` on merge to `main`. That applies `202612040005_employee_latest_context.sql`, builds the cache, and swaps the view in one migration transaction. No follow-up SQL.

The next successful `production_data` sync refreshes the cache. Until that sync, the rows written by the migration are what the view returns. A refresh that loses the 8 second race logs `refresh_failed` and leaves the migration's rows in place.

Edge Function deploy ships the `data-sync` hook with the rest of the functions. The Next.js app pages the directory read on the next Vercel deploy of this commit. This branch does not bump `package.json` or write release notes.

## Rollback

Run `docs/employee-directory/ROLLBACK.sql` on the database, then revert the application commit. The script puts the old view back verbatim, drops the cache table and functions, and deletes version `202612040005` from `supabase_migrations.schema_migrations`. Context rows are derived, so dropping them loses nothing that `raw.production_data` cannot rebuild. Revert the `data-sync` change so a later sync does not call the dropped function. Merge that revert before the next deploy. If the migration file is still on `main`, the next push runs it again; the file is idempotent and would put the cache back. No production data rows are deleted.
