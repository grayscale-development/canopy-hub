# Department dashboard snapshots

Processing (`/reports/processing`) and Underwriting (`/reports/underwriting`) stay on the last good daily snapshot. A slow or failed morning sync must not blank the page.

This document is the design. Code that follows it lives on `fix/dashboard-snapshot`. Nothing here connects to staging or production, sends a message, or runs a vacuum.

## Problem

`components/department-dashboard/department-report-page.tsx` calls `fetchDepartmentDashboard` in `lib/hub-data.ts`, which calls `data.get_department_dashboard`. The current body is `supabase/migrations/202611240005_department_dashboard_io.sql`. Any error replaces the page with a full-page red line, `Data load failed. Reference: <8 hex>.`

On 1–2 Dec 2026 every one of those errors was Postgres `57014` (`canceling statement due to statement timeout`). `authenticator` / `authenticated` use `statement_timeout = 8s`. The page has no last-good copy, so an 8s cancel is a blank report.

The same morning sync that should refresh the report also fills `raw.row_ingest_log` until the buffer cache is cold, and the production-data sync itself has been failing.

## Measured facts (read-only, 3 Dec 2026)

These numbers are the production measurements supplied with the task. This work did not reconnect to measure them again.

| Fact | Value |
| --- | --- |
| Warm `get_department_dashboard` | Underwriting 1.2 s, processing 0.85 s (events hidden) |
| Cold after PR #259 | 4.2–5.6 s |
| Underwriting window | 41,729 events, 11,529 distinct loans |
| Processing window | 17,398 events, 9,078 loans |
| `shared_buffers` | 256 MB |
| `raw.production_data` | 134 MB heap, 63,928 rows, 59% all-visible, 18% dead tuples, autovacuum scale factor 0.2, no reloptions |
| `raw.processing_events` | 69 MB, 18,715 rows |
| `raw.underwriting_events` | 71 MB, 44,631 rows |
| `idx_raw_underwriting_events_event_date_cover` | 9 MB → 33 MB in 9 days |
| Branch lookup | Per-loan lateral on `raw.production_data` uses `idx_raw_production_data_loan_number_branch` and still heap-fetches almost every row |
| Hash churn | `source_record_hash` is `stableHash` of the row after `withMeta()` adds the full Qlik `raw_payload`. Production rows also include day-count measures that change daily. About 99% of event rows and 80–100% of production rows are “updated” every morning. |
| `raw.production_data` sync | Failed every day since 20 Nov 2026. Last success 4 Nov 2026. |
| 3 Dec edge log | `data-sync failed ... Unable to insert row ingest logs: canceling statement due to statement timeout` |
| `raw.row_ingest_log` | 1.28M rows, 2 GB heap, 3.95 GB total, primary key 608 MB. Stores a full payload jsonb for inserted, updated, and unchanged rows. |
| Retention | 90-day cleanup timed out on 31 Oct 2026. Policy is now 14 days (`row_ingest_log_90d` is the historical key) but the backlog remains. |
| `sync_runs.error_message` | Truncated around 530 characters. `continueRun` stores `Unable to continue data sync: ` plus `text.slice(0, 500)` of the HTTP body. That body puts `sourceConfig` before `error`, so the real cause is cut off. |
| `specialist_points_old` | `loadExistingHashes` (`.in()` chunks of 100) also hit `statement_timeout`. |

`idx_row_ingest_log_created` on `raw.row_ingest_log(created_at)` already exists (`202607270001`). The cleanup still cannot keep up because each logged row carries a full payload and unchanged rows are logged one by one.

## What stays the same

- Metric definitions stay inside `data.get_department_dashboard`. The refresh calls that function. It does not copy the aggregates.
- The window reference date stays `getBusinessCalendarDate()` (`America/Denver`). Phoenix is used for the “Updated at” label, the freshness window, and the 9:00 cutoff. Denver and Phoenix match in winter and differ by an hour in summer; changing the metric window would move `window_end` for part of the year.
- `department-dashboard.events.view` still decides whether the event table is requested. The page strips month, week, event, and page from the query when the permission is absent, as it does today.
- Reports stay available to signed-in users. Anonymous roles get nothing.

## Design

### Snapshot filter strategy

Precompute **single-dimension** keys only, per department:

1. Default: no branch, no org, no month.
2. One row per branch id in the default payload’s `filters.branches`.
3. One row per org id in `filters.orgs`.
4. One row per month id in `filters.months`.

Not the cartesian product. Week-of and event-name are not snapshot keys.

Cost. The default call is the cold one (measured 4.2–5.6 s). Later calls reuse the cache (warm measurements 0.85–1.2 s). Branch count is the size of the filter list the default payload already builds, on the order of the branches that appear in the 12-month window, not every branch row in `raw.branches`. Org count is the org filter list. Months are about 13. A few hundred calls at about 1 s warm is minutes, not a page-view. The refresh runs off the user path. The cron command sets `statement_timeout` to 15 minutes around the full pass. If a department’s variant list cannot finish inside that limit, finished variants stay, unfinished ones keep yesterday’s row, and an alert is written. The function does not delete rows to “catch up”.

Why not every combination. Branch × org × month × week × event is tens or hundreds of thousands of calls of the same heavy function. That does not fit a morning job. The equality check for this change is default, one branch, one org, and one month, which this set covers.

Page lookup:

- Zero or one of branch, org, and month: one indexed read of that key.
- Two or more of branch, org, and month: the combination is not stored. The page keeps its shell and says to pick one filter. It does not substitute another key’s numbers.
- Week and event name do not change the snapshot key. They filter only the separate event table. Summary tables stay on the daily snapshot for the selected single filter. When either is set, the page says so in the filter card. That is a narrower summary than today’s live RPC, chosen so the page never recomputes.

Filter dropdowns come from the **default** snapshot, whose `filters` object is built from the unfiltered window (the RPC already does this). A branch snapshot is not used as the option list, so choosing a branch does not empty the other dropdowns.

Each stored payload is the jsonb returned by `data.get_department_dashboard` for that key with `p_event_limit = 0` and `p_event_offset = 0`. `events.rows` is empty. `events.total` is whatever the function returns at limit 0. The page ignores that event block and loads events separately when the permission allows.

### Data model

`raw.department_dashboard_snapshots`

| Column | Notes |
| --- | --- |
| `department` | `processing` or `underwriting` |
| `branch_id` | `''` means all branches |
| `org_id` | `''` means all orgs |
| `event_month` | `null` means all months in the window |
| `payload` | jsonb from `data.get_department_dashboard` |
| `computed_at` | `timestamptz`, set only after a successful build |
| `source_sync_run_ids` | uuid array of the run that triggered the refresh, when known |
| `status` | always `ready` on the row that readers see |

Primary key `(department, branch_id, org_id, event_month)` with `event_month` stored as `date` and nulls distinct (`nulls not distinct` is not required: the default month uses a sentinel date `0001-01-01` in the key only, and the column itself stays null for the default). Implementation uses a unique index on `(department, branch_id, org_id, coalesce(event_month, '0001-01-01'))`.

`data.department_dashboard_snapshots` is a `security_invoker` view, `select *` of the raw table. Authenticated may select. Anonymous and `public` may not. Writes are service role only. RLS on the raw table: authenticated select where `auth.uid()` is not null; no insert, update, or delete policy for authenticated.

There is no `refreshing` status that hides the previous payload. A new payload replaces the old one in a single `insert … on conflict do update` after the function call has returned.

### Refresh

`app_private.refresh_department_dashboard_snapshots(p_department text, p_sync_run_id uuid default null)` is `security definer`, `search_path = ''`, `work_mem = 64MB`. On PostgreSQL 15 a function `SET statement_timeout` does not arm a timer when the session timeout is 0 (checked on postgres 15.8.1.085). The `pg_cron` command therefore runs `set local statement_timeout = '15min'` and then the refresh in one transaction. The function also stops starting new variants after 14 minutes. The variant already running finishes under that 15 minute statement cap.

`data.refresh_department_dashboard_snapshots(text, uuid)` is a thin `security invoker` wrapper. Execute is revoked from `public`, `anon`, and `authenticated`, and granted to `service_role` only.

The function:

1. Checks the department.
2. Sets the reference date to the current `America/Denver` calendar date, matching `getBusinessCalendarDate()`.
3. Builds the default payload. On success, upserts it.
4. Reads branch, org, and month ids from that payload and builds each variant the same way.
5. A failure on one variant raises nothing outward until the others have been attempted. The failed key is left untouched. The function records one `refresh_failed` alert and returns a jsonb summary (`built`, `failed`, `duration_ms`).
6. If the whole call’s duration is over 120 s, it also records `refresh_slow`. A normal refresh is already longer than the 3 s page threshold (underwriting is about 6 s before variants), so that threshold does not apply to refresh. A refresh that fails to replace a row never deletes that row.

Who calls it:

- `data-sync`, after a chunk finishes with `status = 'success'` (not the intermediate `running` chunk) for `production_data`, `processing_events`, or `underwriting_events`. It calls `data.refresh_department_dashboard_snapshot_default`, which writes the unfiltered row and returns. The call is `EdgeRuntime.waitUntil` when that exists, otherwise it is awaited. A refresh error is logged and does not change the sync status and does not roll back the upsert that just committed. The full branch, org, and month pass is not done here: one PostgREST statement cannot outlive the authenticator's 8s timeout, and a cancel would roll the default row back with the variants.
- A `pg_cron` fallback, two jobs, `department_dashboard_snapshot_refresh_processing` and `department_dashboard_snapshot_refresh_underwriting`, schedule `0 14,15 * * *`. The body runs only when the `America/Phoenix` hour is 7 or 8. That is after `data_sync_dispatch_daily_0600_denver` (Denver hour 6, which is 6:00 Phoenix in winter and 5:00 Phoenix in summer). Each job calls the definer function for one department, after `set local statement_timeout = '15min'`. Creating these jobs is part of the snapshot migration. They write snapshots only.

The first refresh after deploy has nothing to serve until it finishes. The page shows the in-layout empty state until then. The morning dispatch plus the 7:00/8:00 Phoenix fallback is what fills it. A deploy does not run a refresh by itself.

### Pages

`DepartmentReportPage` reads one snapshot row. It does not call `data.get_department_dashboard` on the request path.

Shell matches Pipeline and the reports index: `SidebarProvider`, `AppSidebar`, breadcrumb header. That shell stays up for every state below. The reference id is `console.error` only.

| State | What the person sees |
| --- | --- |
| Snapshot read succeeds, `computed_at` inside the freshness window | Numbers, filters, and `Updated <date time America/Phoenix>`. |
| Same, but past the window | The shell and title stay. The numbers, filters, and event list are not shown. A calm notice says `This report is delayed. Updated <date time America/Phoenix>.` The timestamp is `computed_at` in Phoenix. |
| No row | The shell, the report title, and `This report is not ready yet.` No red full-page line. |
| Read throws, one retry also throws | The shell and `This report could not be loaded.` Reference id only in the server log. |
| Branch + org, or any pair among branch, org, and month | The shell and `Choose one of branch, organization, or month. The page does not store those filters together.` A link returns to the report with those filters cleared. |
| `department-dashboard.events.view` | Event table from `data.get_department_dashboard_events`. Its failure or timeout leaves the summary in place and shows `Events are unavailable right now.` |
| Week or event filter set | Short note that those filters apply to the event list. Summaries stay on the snapshot. |

One retry means two attempts total. There is no third try and no live RPC fallback.

`Updated` uses `America/Phoenix` on the server so the first paint is already Phoenix time.

### Events

`data.get_department_dashboard_events(...)` is `security invoker`, `search_path = ''`. Granted to `authenticated` and `service_role`. Revoked from `public` and `anon`. The authenticator `statement_timeout` of 8s is the cap. A function `SET` of 3s does not shorten that timer on PostgreSQL 15, so the function does not set one. A timeout or other error leaves the summary in place.

It returns no rows unless `app_private.user_has_permission_code(auth.uid(), 'department-dashboard.events.view')` or the role is `service_role`. The page still checks the permission before calling, which is the gate that exists today. The function repeats it so a direct RPC cannot skip the page.

The query reads the event covering index, not `raw_payload`. It filters the window and the requested branch, org, month, week, and event name, orders as the dashboard does (`event_date desc`, `event_at desc`, employee label, app id, external key), and applies limit/offset (page size 100, max limit 200). Branch name is a lateral lookup only for the page’s app ids (at most 100), not for every loan in the window. The total count uses the same filters and does not build row jsonb.

Processing gets a covering index in the same shape as `idx_raw_underwriting_events_event_date_cover` (`202611240003`), including the processing measure columns and excluding `raw_payload`. It is a plain `CREATE INDEX`, not `CONCURRENTLY`, because `supabase db push` runs migrations inside a transaction. Processing is about 19k rows, so the SHARE lock should be seconds. Reads are not blocked.

### Freshness window

Business days are Monday through Friday in `America/Phoenix`. There is no holiday calendar. A weekday that is a company holiday is still a business day for this window. Friday’s snapshot is valid through the end of Monday. A Monday holiday does not extend it into Tuesday.

`computed_at` maps to its Phoenix calendar date `D`. The snapshot is fresh through the end of the next business day after `D` (that whole Phoenix date, inclusive).

| Snapshot Phoenix date | Valid through |
| --- | --- |
| Thursday | Friday end of day |
| Friday | Monday end of day |
| Saturday | Monday end of day |
| Sunday | Monday end of day |
| Monday | Tuesday end of day |

After that date, the page keeps the shell and shows the delayed notice instead of the numbers. Very stale figures are not left on screen. The notice includes the Phoenix “Updated” timestamp. A timestamp more than 36 hours ahead of the server clock is treated as delayed. A few minutes of clock skew is still fresh. Phoenix does not observe daylight saving time. Denver (the metric window) is one hour ahead of Phoenix in summer; the refresh runs at 7:00 and 8:00 Phoenix, which is the same calendar date in Denver, so the freshness date and the metric date do not split.

Pure functions live in `lib/dashboard-freshness.ts` and are unit tested, including Friday → Monday.

### Stable hashing

`finalise` in `supabase/functions/_shared/transforms.ts` hashes the typed business columns only.

Excluded from `source_record_hash`:

- `raw_payload`
- `business_days_in_current_status`
- `business_days_since_pre_processing`
- `business_days_to_closing`
- `source_record_hash` and `last_synced_at` if they are ever present on the object being hashed

`external_row_key` is unchanged. Callers that pass `stableHash(row)` as the key still hash the full row, including `raw_payload`. Changing those keys would insert a second copy of every corporate-turn-time and specialist-points-old row.

The stored row still contains `raw_payload` and the day-count columns. Only the hash ignores them.

Readers of the three day-count columns, searched across `app/`, `lib/`, `components/`, and `supabase/`:

- Written only in `mapProductionData` (`transforms.ts`).
- Declared on `public.production_data` / `raw.production_data` (`202603270002`).
- `data.production_data` is `select p.*`, so the columns are on the view.
- Pipeline, file viewer, leaderboards, and Milo’s listed selects do not read them. No screen renders them.

Because nothing displays them, this change does not add a read-time recomputation. The stored numbers update only when some other business column changes. If a later screen shows them, it must compute them from dates at read time rather than trust the stored snapshot of a daily counter.

Other daily measures (corporate turn times, file-quality touch counts, specialist points) stay inside the hash. Those values are the business data.

**One-time pass after deploy.** Stored hashes include `raw_payload` and, for production, the day counts. The first sync after this function is deployed sees every row as changed and updates it once. The following mornings skip rows whose typed business columns are unchanged. That first pass is a full rewrite of each synced table. It is expected. It is not a migration and it is not a truncate.

`transforms_test.ts` today expects `source_record_hash` to change when only the raw payload changes. That test is updated to expect the opposite.

### Daily production_data sync

`row_ingest_log` writes:

- Unchanged rows are not inserted. `sync_runs.skipped_count` already counts them.
- Inserted and updated rows are logged **without** `payload`.
- Failed and skipped rows are logged **with** `payload`, so the reject reason can be diagnosed.
- Inserts stay in small batches (100).
- A log insert error is logged and the sync continues. It does not throw, does not mark the run failed, and does not undo the target upsert.

`loadExistingHashes` stops using a hundred-key `.in()` under the 8s role timeout. It calls `raw.load_source_record_hashes(table, keys)`, a thin invoker wrapper around `app_private.load_source_record_hashes`. The authenticator `statement_timeout` of 8s is armed on the outer PostgREST statement. On PostgreSQL 15 that timer cannot be raised from inside the function (`set_config` and a function `SET` clause both leave it in place; checked on postgres 15.8.1.085). The function does not try to raise it. It turns `enable_seqscan` off for its own statement and joins `unnest(keys)` to `external_row_key`, the primary key, so the plan is a nested-loop index scan. The table name must match the allow-list exactly, then `format('%I')` quotes it. Keys are a bound parameter. More than 500 keys is rejected. The client sends chunks of 500, so one continuation (`QLIK_MAX_ROWS_PER_RUN`, default 1,000) is two lookups. Execute is service role only.

The first sync rewrites the measured tables once: 63,928 production rows, 18,715 processing rows, and 44,631 underwriting rows, plus the smaller reference tables. Each rewritten row adds one `row_ingest_log` row and that row has no payload. Unchanged rows are not logged. That is on the order of 1.3e5 narrow log rows, once, against a table that already holds 1.28M payload-bearing rows. Continuations stay at 1,000 source rows. The nightly prune deletes only expired rows (up to 200,000 a night) and does not have to clear this burst the same night.

`continueRun` puts the real error first. The thrown message is `Unable to continue data sync: <error field or a short status>`. `sourceConfig` is not copied into `sync_runs.error_message`. The HTTP error body puts `error` before `sourceConfig`. `error_message` is stored as the error text, truncated to 2,000 characters only after the cause is at the front. Dispatch’s `text.slice(0, 500)` is replaced with the same “error first” extraction.

Retention that can keep up, in the migration (ongoing only, not a backlog wipe):

- `raw.prune_row_ingest_log(p_batch_size int, p_max_batches int)` is a procedure. Each batch deletes at most 2,000 rows older than the `row_ingest_log_90d` interval, ordered by `created_at`, using `idx_row_ingest_log_created`, then `COMMIT`s. A timeout loses one batch, not the night.
- A separate Denver 02:30 cron calls this procedure with a cap (100 batches, 200,000 rows). It is not prefixed onto `data_retention_cleanup_daily_0230_denver`: that job is a `DO` block, and pg_cron runs a multi-statement command in one transaction, which rejects `COMMIT`. The procedure is its own `CALL`.
- This does not `TRUNCATE`, `VACUUM`, or `REINDEX`.

### Alerts

No existing mechanism sends mail from these paths. Wiki alerts, the feedback inbox, and `ai_action_log` are separate products. This change does not post to them and does not send email, Slack, or any other outbound message.

`public.hub_alerts`

| Column | Notes |
| --- | --- |
| `id` | uuid |
| `created_at` | timestamptz |
| `kind` | `page_slow`, `snapshot_read_slow`, `refresh_slow`, `refresh_failed`, `sync_failed`, `sync_missed_cutoff` |
| `source_key` | nullable |
| `department` | nullable |
| `run_id` | nullable |
| `duration_ms` | nullable |
| `message` | text |
| `details` | jsonb |
| `phoenix_date` | date, for dedupe |

RLS on. Authenticated select only when `public.user_has_permission_code(auth.uid(), 'advanced-settings.access')` or the role is `service_role`. Inserts are service role only (the Next.js server uses the service-role admin client). Revoke from `public` and `anon`. This table has a select policy, so it is not added to the policyless allowlist in `scripts/supabase-security.mjs`.

Dedupe, so a refresh loop cannot flood the table:

- Slow kinds and `refresh_failed`: one row per `(kind, department, source_key, phoenix hour)`.
- `sync_failed`: one row per `(kind, run_id)`.
- `sync_missed_cutoff`: one row per `(kind, source_key, phoenix_date)`.

Thresholds:

- Page load or snapshot read over 3,000 ms → slow alert.
- Snapshot refresh over 120,000 ms → `refresh_slow`. Failure is `refresh_failed` at any duration. A normal morning refresh does not alert.
- `production_data`, `processing_events`, or `underwriting_events` ends `failed` or `partial` → `sync_failed`.
- Those three sources have no `success` run whose `completed_at` falls on the current Phoenix date by 09:00 `America/Phoenix` → `sync_missed_cutoff`.

The cutoff check is `app_private.raise_dashboard_sync_cutoff_alerts()`, security definer, service role only via a `data` wrapper. `pg_cron` job `department_dashboard_sync_cutoff` runs at `0 16 * * *` and only when the Phoenix hour is 9. It inserts rows. It does not call `net.http_post` and does not send mail.

Structured log line, from the Next.js server and from `data-sync` (not from `pg_cron`, which cannot write a Vercel log):

```text
[hub-alert] kind=<kind> department=<department> source=<source_key> duration_ms=<n> message=<message>
```

The line is one JSON object after the tag when the logger already emits JSON. The tag `[hub-alert]` is stable.

Settings → Data syncs (`advanced-settings.access`) lists the latest hub alerts under the existing sync table. No new nav item.

**Vercel log alert (needs separate OK).** Do not add a cron to `vercel.json` in this change. Suggested rule, for Zach to create later: match log text `[hub-alert]` on the Canopy Hub production project, notify the existing on-call channel. Until that rule exists, the Settings table is the operator surface and the cutoff cron still stores rows.

### Migrations that apply on merge

Deploy runs `supabase db push --linked --include-all --yes` on every file in `supabase/migrations` (`.github/workflows/deploy.yml`). These files **would apply on merge**:

| File | What it does |
| --- | --- |
| `supabase/migrations/202612030001_department_dashboard_snapshots.sql` | Snapshot table, view, RLS, grants, refresh function, events function, processing covering index, refresh cron, cutoff function and cron, `hub_alerts`. |
| `supabase/migrations/202612030002_ingest_hash_and_log_prune.sql` | `load_source_record_hashes`, `prune_row_ingest_log`, and a separate 02:30 Denver cron that calls the procedure. The existing retention job is left as it is: a `CALL` cannot be prefixed onto that job’s `DO` block, because pg_cron wraps multiple statements in one transaction and a procedure `COMMIT` would then fail. No delete of current rows when the migration runs. |

Both are additive. Neither truncates, vacuums, reindexes, or updates existing report rows except by creating empty objects and cron jobs.

### Needs separate OK (not in `supabase/migrations`)

A file under `supabase/migrations` would apply on the next production deploy. These stay under `supabase/pending/` with a header `NEEDS SEPARATE OK` and instructions in `supabase/pending/README.md`.

| File | Why it is held |
| --- | --- |
| `supabase/pending/autovacuum_department_tables.sql` | `autovacuum_vacuum_scale_factor = 0.02`, `autovacuum_analyze_scale_factor = 0.02`, vacuum and analyze threshold `1000` on `raw.production_data`, `raw.processing_events`, `raw.underwriting_events`, and `raw.row_ingest_log`. Changes autovacuum behavior on hot tables. |
| `supabase/pending/row_ingest_log_onetime_cleanup.sql` | Manual, not a migration. Batched `DELETE` of rows older than 14 days, then comments that `VACUUM (ANALYZE)` and `REINDEX` are further separate steps. Nothing in CI, deploy, or app startup runs it. |

Do not run either file in this branch’s verification. Do not `VACUUM` or `REINDEX` the shared local database.

Gate from Zach, still open after this branch: cold-cache page-data p95 under 200 ms is the target this branch measures locally; last-good fallback and alerts are in this branch; the daily sync has to finish in production after deploy; the result is held for 7 days with a second review. Vacuum and reindex stay behind the separate OK.

## Rollback

Each part can go back without the others.

1. **Page reader.** Revert `department-report-page.tsx` and `lib/hub-data.ts` to call `data.get_department_dashboard` again. Snapshots can stay. The old RPC is not dropped.
2. **Refresh cron.** `select cron.unschedule(jobid) from cron.job where jobname in ('department_dashboard_snapshot_refresh', 'department_dashboard_sync_cutoff');` The data-sync hook is a code revert.
3. **Snapshot table.** `drop view data.department_dashboard_snapshots; drop table raw.department_dashboard_snapshots;` after the page no longer reads it. Drop the refresh functions first.
4. **Events function and processing index.** Drop `data.get_department_dashboard_events`. `drop index raw.idx_raw_processing_events_event_date_cover;` The underwriting covering index stays; it is older.
5. **Hash.** Redeploy the previous `data-sync` bundle. Hashes change again on the next sync (another full update). No key format change, so no truncate.
6. **Ingest log.** Redeploy the previous function to restore per-row unchanged logs and payloads. `drop procedure raw.prune_row_ingest_log;` and restore the previous retention cron command from `202610300001`. The `created_at` index stays. If the prune is dropped, re-enable the retention policy so `row_ingest_log` still has a cleanup owner: `update raw.retention_policies set is_enabled = true where policy_key = 'row_ingest_log_90d';` See [Row ingest log cleanup owner](../row-ingest-log-single-owner/SPEC.md).
7. **Alerts.** `drop table public.hub_alerts;` Drop the cutoff function. Settings card reads an empty list once the table is gone, so revert the card in the same release.
8. **Autovacuum and one-time cleanup.** Not applied by this branch. Resetting reloptions later is `alter table … reset (autovacuum_vacuum_scale_factor, …)`. A cleanup that has already deleted rows cannot be restored from the log.

Do not re-grant anonymous execute, and do not disable RLS, to “fix” a missed grant. Grant the specific role that the rollback needs.

## Verification

### Tests

- Unit: hash ignores `raw_payload` and the three day-count fields; a business-column change still changes the hash; `external_row_key` for production stays the loan number.
- Unit: freshness, including Thursday → Friday, Friday → Monday, Saturday → Monday, and a date past the window. No holiday list.
- Unit: snapshot reader tries twice and does not call the live dashboard RPC. Event permission still strips month, week, event, and page.
- Unit: alert helper treats a page or snapshot read duration `> 3000` as slow and does not emit at 3000. Snapshot refresh alerts only after 120000 ms.
- SQL, on a throwaway Postgres or PGlite with the dashboard function loaded: for both departments, default, one branch, one org, and one month, the snapshot `payload` equals `data.get_department_dashboard` for the same arguments and `p_event_limit = 0`. Zero key diff.
- SQL: authenticated can select the snapshot view; authenticated cannot execute refresh; service role can; events function returns no rows without `department-dashboard.events.view` and returns rows with it.
- Deno: unchanged-row hash, log rows omit payload for inserted/updated, unchanged rows produce no log row, log insert failure does not throw.
- Repo CI scripts: `pnpm lint`, `pnpm typecheck`, `pnpm test:unit`, `pnpm test:coverage` as far as the unit job goes, `pnpm test:functions`, and the DB tests that do not need a destructive reset of a shared stack. Playwright is run when the local app and local Supabase are up. Results are reported with what was skipped.

### Timings

Throwaway Postgres from the local `supabase/postgres` image, port **55432**, removed afterward. Not the shared `canopy-hub-sync` database on 54322.

Fixture, synthetic:

- 63,928 `raw.production_data` rows, ~1.5 KB `raw_payload`, then an update of about 18% of rows so dead tuples exist.
- 18,715 processing events and 44,631 underwriting events, ~900 B payloads, distinct `app_id` counts at the production figures above (9,078 and 11,529).
- `row_ingest_log` of at least 1.2M rows when the load finishes in reasonable time; if it does not, record the count actually loaded.

Measure at least 20 iterations, p50 and p95:

| Measure | Target |
| --- | --- |
| Live RPC, cold and warm, both departments, events hidden (`p_event_limit = 0`) | Recorded, no pass gate other than “known slow” |
| Snapshot primary-key read, cold (`shared_buffers` cleared by restart) and warm | Cold p95 **< 200 ms** |
| Snapshot refresh, both departments, default plus the single-dimension variants on this fixture | Well under 15 minutes, and under a 150 s edge `waitUntil` budget for the default-sized variant set this fixture produces |
| Production-data-sized upsert with the old log shape vs the new log shape | New path faster and not dependent on a payload write for unchanged rows |

### Screenshots

Dev server from this worktree on port **3003**. Ports 3000–3002 are left alone. Authenticated as Continue as Dev. Widths 1280 and 390.

Saved under `screens/dashboard-snapshot/`:

- `processing-normal-{1280,390}.png` with Updated at
- `underwriting-normal-{1280,390}.png`
- `processing-stale-within-window-{1280,390}.png`
- `processing-delayed-{1280,390}.png` shows the shell and the delayed notice, not the metric tables
- `processing-no-snapshot-{1280,390}.png`
- `processing-read-failed-{1280,390}.png` after the single retry

Stale, delayed, and missing rows are local snapshot edits for the capture, then put back when the capture is done. The read-failure shot uses `DASHBOARD_SNAPSHOT_FORCE_READ_FAILURE=1` with `NODE_ENV !== 'production'` only.

If the shared local Supabase must receive the new migrations for the UI, apply those two migration files only. Do not reset, truncate, or edit help-desk or wiki tables.

## Explicitly out of scope

- Push, pull request, GitHub comment, merge, deploy.
- Any connection to staging or production, including read-only.
- Email or other outbound notifications. Tests must not send.
- `VACUUM`, `REINDEX`, `TRUNCATE`, or a one-time delete of the 4 GB log.
- Applying the autovacuum reloptions.
- A Vercel log-alert rule or a new `vercel.json` cron.
- Enabling or disabling Qlik feeds, or the historical event-table truncate in `docs/department-dashboards.md`.
- Forking metric SQL into a second implementation.
- Version bump. Released as 2.2.3 with `docs/releases/2.2.3.md`.
