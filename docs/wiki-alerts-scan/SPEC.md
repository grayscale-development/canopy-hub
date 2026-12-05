# Wiki alerts scan: finish inside the Vercel limit

The daily wiki alerts scan must finish, or stop at a saved cursor and continue on the next invocation. Today it never reaches `saveScanState()`, so the watermark stays null and every morning repeats a full scan until Vercel kills it at 300 seconds.

This document is the design. Code that follows it lives on `fix/wiki-alerts-scan`. Nothing here connects to staging or production, sends a message, or touches other worktrees.

## Problem

Measured read-only in production on 4 Dec 2026.

- Vercel cron `0 13 * * *` calls `GET /api/wiki/alerts/scan` (06:00 America/Phoenix). Runtime logs: `Vercel Runtime Timeout Error: Task timed out after 300 seconds` on 3 Dec and 4 Dec at 13:05:44Z. The same error cluster starts 23 Nov 2026.
- `public.wiki_alert_scan_state`: `last_success_at` is null and `last_page_updated_at` is null. The scan has never finished.
- Supabase edge logs: five HTTP 500s on `GET /rest/v1/wiki_page_revisions?select=id,node_id,blocks&id=in.(…)` around 13:03Z on 4 Dec. Those are statement timeouts inside the scan, overlapping the 06:00 data-sync window.
- 130 non-archived wiki pages. `wiki_alerts` has three rows, all from 23 Nov 2026.

The job is still gated by `CANOPY_ALLOW_PRODUCTION_ALERTS_JOB` and the bearer secret. This change does not turn the gate on or off.

## Root cause

`scanWikiAlerts` in `lib/wiki-alert-scan.ts` reads `last_page_updated_at`. With no watermark, and `options.full` unset, the page query is every non-archived page. The loop is sequential:

1. `detectWikiDuplicates(..., job=true)` per page. For each page that loads every visible node and every current revision's blocks, in `.in()` batches of 100 (`lib/wiki-duplicates.ts`). That is the query in the 500s. 130 pages repeat it.
2. Another `wiki_page_revisions` read per page for the blocks used to build the recommendation.
3. Per candidate, alert reads and writes, then `createChatResponseWithOpenAI` for an overlap recommendation. The chat call has no timeout. A thrown provider error is already caught and replaced with deterministic text; a hung call is not.

`saveScanState()` runs only after that loop. The function is killed at 300 seconds, so the singleton row never gains `last_success_at` or `last_page_updated_at`. The next morning starts over.

A page-level error sets `hadFailure` and, even if the function survived, would refuse to advance the watermark. Statement timeouts therefore also pin the scan on a full walk. Idempotent alert writes already exist for a pair (`wiki_alerts_open_pair_unique` on the open pair, and the scan updates an open row when it finds one). They never get a chance to make the second day cheap, because the first day never records success.

## What stays the same

- `wikiAlertsJobGate()` and the `Authorization: Bearer` check in `app/api/wiki/alerts/scan/route.ts`. Missing flag or bad secret still returns 403 or 401 before any database work. The cron secret and `CANOPY_ALERTS_SCAN_SECRET` stay as they are.
- `GET` and `POST` stay the same handler.
- Alert shape, recommendation JSON, identical-page clustering, copy suppression, and the manual scan lease are unchanged.
- A clean incremental run with a watermark and no newer pages still skips detection and only refreshes `last_success_at`.
- A page detection error or a pair write error still marks the pass failed and does not advance `last_page_updated_at`. Those pages are retried on a later pass. The open-pair unique index still prevents a second open row.
- No mail, Slack, or other outbound message. The only new HTTP call is the route calling itself to continue a pass (below).
- `supabase/functions/data-sync` is not modified.
- No version bump and no release note. 2.2.5 is a separate release step.

## Design

### Time box

`SCAN_TIME_BUDGET_MS` is 240000. The scan records `Date.now()` at the start of the pass work and does not start a new page detection once elapsed time reaches the budget. In-flight detections finish (`SCAN_PAGE_CONCURRENCY` is 4). Alert writes for pages already detected may continue until the budget plus one recommendation timeout, so a detection pass that consumes the whole budget still persists a cursor. A recommendation call is capped at `RECOMMENDATION_TIMEOUT_MS` (8000) and then uses the existing deterministic summary, the same as a provider error. That path does not fail the run.

240 seconds plus one 8 second recommendation, with a short state write after that, is inside 250 seconds and inside the 300 second platform limit.

### Cursor

Pages are ordered by code-unit comparison of `updated_at`, then `id`, ascending. That is the same order as the cursor predicate and as `(updated_at, id)` in PostgreSQL for these ISO timestamps. The cursor is the last page in the contiguous prefix that finished detection and alert writes for this invocation. Each candidate pair is charged to both page ids, so the cursor stays behind either endpoint until that pair has been through every write phase.

`public.wiki_alert_scan_state` gains nullable columns (see Migration). On a partial return the scan writes:

- `cursor_page_id`, `cursor_updated_at`
- `pass_started_at`, `pass_max_updated_at` (frozen at the start of the pass)
- `pass_full` (true when this pass ignores the watermark, including a resumed manual full scan)
- `pass_had_failure`
- `run_started_at` cleared

It does not set `last_success_at` and does not change `last_page_updated_at`.

The next invocation sees `pass_started_at` and reads pages strictly after the cursor, still bounded by `pass_max_updated_at`, and still ignoring the watermark when `pass_full` is true. When no pages remain:

- No failure in the pass: set `last_success_at`, set `last_page_updated_at` to `pass_max_updated_at`, clear the cursor and the pass columns.
- Any failure in the pass: leave `last_success_at` and `last_page_updated_at` as they were, clear the cursor and the pass columns. The next run walks the same set again. Alert writes are idempotent, so a repeated page updates the open row instead of inserting another.

The scan claims the run with one conditional write before it does other work. If the state row is missing it inserts `run_started_at`. If the row exists it updates `run_started_at` only when the current value is null, older than `SCAN_STALE_RUN_MS` (360000, longer than `maxDuration`), or more than 360000 ms in the future. Zero rows means another invocation holds the lease: this one returns `{ skipped: true, reason: "in_progress" }` and does not write. A timestamp a few minutes in the future still counts as held, so clock skew does not start a second runner. Winning a claim whose previous marker was stale (unparseable, at least 360000 ms old, or at least 360000 ms ahead) inserts one `alerts_scan_failed` hub alert. A killed invocation is not released explicitly. The marker stays until it is stale, which is longer than `maxDuration`, and the next claim takes over. The winner clears `run_started_at` on every successful state save, including the unchanged fast path and a partial cursor save. A thrown error clears it only when this invocation won the claim.

A caught error in the route, or a state save that returns `stateSaved: false`, also inserts `alerts_scan_failed`. The settings action still takes `acquire_wiki_alert_manual_scan` before calling the scan. If the scan lease returns `in_progress`, the action uses the existing "already running" error. If the scan returns `resume: true`, the action reports partial, and the card says the check did not finish and will continue on the next run. An open pass keeps its `pass_full` value.

### Revision reads and concurrency

Once per invocation the scan loads the duplicate corpus with `job` true: visible nodes, then `wiki_page_revisions` blocks with one `.in()` per batch of `REVISION_READ_BATCH` (20) ids. 20 keeps the PostgREST URL and the statement smaller than the batch of 100 that timed out on 4 Dec. Interactive `detectWikiDuplicates` (`job` false) still reads revisions in batches of 100. `detectWikiDuplicates` accepts that corpus and does not query revisions again for those pages. Page detection runs with concurrency 4. If the corpus load throws or returns no blocks, the scan falls back to today's per-page `detectWikiDuplicates` call so a bad prefetch cannot blank the run.

Alert writes for the pages detected in this invocation stay in the existing order (identical, then reclassified, then overlap) so clustering still sees the whole prefix. The open-pair unique index remains the backstop: a unique violation on insert is treated as the row already existing, not as a failed pass.

### OpenAI

`createChatResponseWithOpenAI` takes an optional timeout. The recommendation call uses 8000 ms and `maxRetries: 0`. Timeout, non-JSON, and provider errors keep today's fallback text and still write the alert. There is no separate numeric call cap: calls are one at a time and stop at the write budget. If the provider rejects after the local timeout has already returned the fallback, that rejection is ignored and not logged.

### Cron schedule and continuations

`vercel.json` crons, both `GET /api/wiki/alerts/scan`:

| Schedule | UTC | America/Phoenix |
| --- | --- | --- |
| `30 14 * * *` | 14:30 | 07:30 |
| `30 15 * * *` | 15:30 | 08:30 |

Phoenix does not observe DST. 07:30 is after the 06:00 data-sync chain and after the 07:00 snapshot refresh hour. The 08:30 slot is a second chance the same morning, after the 08:00 snapshot refresh starts. The 06:00–06:45 sync window and the 06:45 watchdog stay clear of both slots.

The route sets `export const maxDuration = 300`.

Vercel cron limits, from the Vercel docs page "Usage & Pricing for Cron Jobs" (updated 15 Jul 2026). The installed Next.js docs under `node_modules/next/dist/docs` do not state a cron-job cap.

- Every plan: 100 cron jobs per project.
- Hobby: each expression runs at most once per day, and the invocation may land any time in that hour (±59 minutes). Both expressions above are once a day and sit in different hours, so they are legal on Hobby and their windows do not overlap.
- Pro and Enterprise: per-minute precision, so these fire at 14:30 and 15:30 UTC.
- A cron run is a normal function invocation. Hobby function duration tops out at 300 seconds. This route stays at 300 even where Pro would allow more.

One invocation may not finish a cold pass. Two mechanisms cover that:

1. Self-continue. When the scan saved a cursor and pages remain, the route schedules one follow-up `GET` of itself with the same bearer, `x-canopy-alerts-scan-hop`, and `x-canopy-alerts-scan-ack: 1`. `after()` from `next/server` runs that fetch after the response. The acknowledged follow-up returns `{ accepted: true }` as soon as auth succeeds and runs the scan in its own `after()`, so the parent waits only for that short response. The hop starts at 0 for a cron hit and stops after 6 follow-ups (7 invocations in one chain). A hop that finds a fresh `run_started_at` returns `in_progress`. The chain cannot loop if the cursor does not move: the route continues only when the scan reports `resume: true`. The parent fetch gives up after 15 seconds. The cursor is already saved, so a follow-up that never starts is picked up by the next cron slot.
2. The 15:30 UTC cron is the backup when the process is killed after the cursor save and before `after()` runs, and when a chain hits the hop cap. The cursor is durable, so the next slot, or the next day, continues the same pass.

Self-continue is not a substitute for the second cron, and the second cron is not a substitute for self-continue. A kill before `after()` would otherwise wait until the next day. A pass that needs more than two chunks would otherwise take more than one day if the only help were the 15:30 slot.

The follow-up uses the already-checked bearer. It does not add a new auth path. If the production flag is off, the follow-up gets 403 and stops.

### Observability

At the end of an invocation the scan logs one line:

```
[wiki-alerts-scan] { pages, pairs, written, opened, updated, skipped, completed, partial, resume, durationMs }
```

`alerts_scan_failed` is a new `public.hub_alerts.kind`. `app_private.insert_hub_alert` accepts it and inserts at most one row per Phoenix date, the same shape as `sync_missed_cutoff`. The route, the stale-run check, and a failure while grouping identical pages call `recordHubAlert` in `lib/hub-alerts.ts`. Stopping for the time budget before any page is detected does not. A failed insert is logged and does not change the HTTP status. Nothing sends mail.

### Migration

File: `supabase/migrations/202612040003_wiki_alert_scan_cursor.sql`.

Additive. No truncate, vacuum, reindex, or update of existing alert rows.

- `alter table public.wiki_alert_scan_state` add:
  - `cursor_page_id uuid` null, references `public.wiki_nodes(id)` on delete set null
  - `cursor_updated_at timestamptz` null
  - `pass_started_at timestamptz` null
  - `pass_max_updated_at timestamptz` null
  - `pass_full boolean not null default false`
  - `pass_had_failure boolean not null default false`
  - `run_started_at timestamptz` null
- Replace the `hub_alerts` kind check so it also allows `alerts_scan_failed`.
- `create or replace` `app_private.insert_hub_alert` with the new kind and the once-per-Phoenix-date guard. `security definer`, `search_path = ''`. Revoke from `public`, `anon`, and `authenticated`. Grant execute to `service_role` only. The `data.insert_hub_alert` security-invoker wrapper keeps its signature and grants.
- Existing RLS and grants on `wiki_alert_scan_state` stay: enabled, revoked from `public` / `anon` / `authenticated`, `service_role` only. No new table. New columns do not need a new policy.

`deploy.yml` runs `supabase db push` on merge to `main`. This file is the only migration. No post-merge manual step. The new cron expressions register on the production deploy. The job still no-ops with 403 until `CANOPY_ALLOW_PRODUCTION_ALERTS_JOB=true`.

## Rollback

Per part:

1. Code and cron. Revert the PR. The previous `vercel.json` schedule returns. In-flight cursor columns can stay; the old scan ignores them.
2. Instant stop without a deploy. Set `CANOPY_ALLOW_PRODUCTION_ALERTS_JOB` to a value other than `true`, or unset it. The route returns 403 and does not touch the database. This also stops self-continue, because the follow-up hits the same gate.
3. Columns and alert kind. After the old code is deployed, the down script below is safe. It deletes only `alerts_scan_failed` rows, restores the previous kind check and `insert_hub_alert` body from `202612030001_department_dashboard_snapshots.sql`, and drops the new columns. Dropping columns while this branch's code is still deployed makes the state update fail; do the code revert first.

```sql
delete from public.hub_alerts where kind = 'alerts_scan_failed';

alter table public.hub_alerts drop constraint if exists hub_alerts_kind_check;
alter table public.hub_alerts add constraint hub_alerts_kind_check
  check (kind in (
    'page_slow',
    'snapshot_read_slow',
    'refresh_slow',
    'refresh_failed',
    'sync_failed',
    'sync_missed_cutoff'
  ));

-- Then recreate app_private.insert_hub_alert from
-- supabase/migrations/202612030001_department_dashboard_snapshots.sql
-- (security definer, search_path = '', same grants).

alter table public.wiki_alert_scan_state
  drop column if exists cursor_page_id,
  drop column if exists cursor_updated_at,
  drop column if exists pass_started_at,
  drop column if exists pass_max_updated_at,
  drop column if exists pass_full,
  drop column if exists pass_had_failure,
  drop column if exists run_started_at;
```

## Tests and measurement

Targets:

| Check | Target |
| --- | --- |
| Old path, 130 pages | Total time or a projection of the old per-page query loop > 300000 ms |
| New path, same fixture | Each invocation's wall clock < 250000 ms |
| Cold pass | Completes in N invocations, then `last_success_at` is set and the cursor is clear |
| Repeated pages | No second open `wiki_alerts` row for the same pair |
| Run after success | Incremental. No page detection. Well under 250000 ms |
| Time box unit test | Fake timers. Stops at the budget, second call resumes from the cursor, reprocessing a page does not insert a duplicate |

Fixture: 130 non-archived pages, realistic block text, one current revision each. Fifty of those pages form overlap pairs, so the old path issues 50 recommendation calls. Injected latency is deterministic in 150–400 ms per duplicate-detection database round trip and 1000–3000 ms per mocked OpenAI recommendation, chosen so the old loop projects past 300 seconds. The new path is the real `scanWikiAlerts` and the real duplicate detector against an in-memory client with those delays. Embeddings are stubbed. No call to OpenAI, Supabase cloud, or Vercel.

The latency measurement is not part of `pnpm test`. A separate Vitest file under `tests/measure/` is excluded from the default run. The fake-timer resume test is part of `pnpm test`.

SQL: a PGlite test applies the migration on a minimal `wiki_alert_scan_state`, `wiki_nodes`, and `hub_alerts`, checks the new columns, the `on delete set null` foreign key, service-role-only execute, and one `alerts_scan_failed` row per Phoenix date. It does not use the shared local Supabase stack.

Also run `pnpm lint`, `pnpm typecheck`, `pnpm test`, and `pnpm build`. `pnpm test:functions` is not required: `supabase/functions` is untouched.

## What happens on merge

`deploy.yml` applies `202612040003_wiki_alert_scan_cursor.sql` and deploys the app. Vercel replaces the 13:00 UTC cron with 14:30 and 15:30 UTC. The first enabled morning either finishes the cold pass or leaves a cursor. Later mornings, after `last_page_updated_at` is set, scan only pages edited since that watermark. No manual SQL and no env change are required for the fix to take effect. The enable flag stays whatever production already has.
