# Wiki editor autosave

Editors lose work when they leave a Canopy Hub wiki page without pressing Save. Heather Barraza asked to make that hard to do. The people who edit the wiki chose Google Docs-style autosave: saved edits go live to non-editors immediately, the same way today's Save does. Zach approved that on 4 Dec 2026.

This document is the design. It does not bump the app version and it does not add release notes. The change ships later inside release 2.2.5 with other branches.

Nothing here connects to staging or production, sends a message, or touches another worktree.

## Problem

`components/wiki/wiki-editor.tsx` keeps BlockNote content in React state. A change sets `isDirty`. Leaving the browser tab runs `beforeunload` only while that flag is set (around lines 265–273). The only write is the manual **Save Changes** button (around lines 455–470), which calls `saveWikiPageAction` in `app/wiki/actions.ts` (around lines 721–795).

That action has no concurrency token. It always inserts a new `wiki_page_revisions` row, points `wiki_nodes.current_revision_id` at it, then calls `syncWikiPageKnowledgeSource`. That helper calls `indexWikiPage` (Milo embeddings) and `revalidatePath`. Two people editing the same page can overwrite each other. A burst of autosaves would also flood history and reindex Milo on every keystroke pause.

There is no change-note field in the editor. `saveWikiPageAction` accepts `change_note`, and the editor never sends one. Autosave does not add a note field. New autosave revisions store `change_note` null. History, restore, and comparison already tolerate a null note.

## Current behavior

| Piece | Where | What it does |
| --- | --- | --- |
| Dirty flag and Save | `components/wiki/wiki-editor.tsx` | Save is manual. `beforeunload` warns only when `isDirty`. |
| Save action | `app/wiki/actions.ts` `saveWikiPageAction` | Insert revision, move `current_revision_id`, index, revalidate. Checks `beta.1` and `wiki.manage` via `getWikiManagerClient`. |
| Restore | `restoreWikiRevisionAction` in the same file | Inserts a **new** revision copied from the chosen one, then moves the pointer. |
| Reviewed merge / Milo | `app_private.apply_wiki_reviewed_revision`, called by `app_private.apply_milo_edit` | Inserts a new revision only when `current_revision_id` still equals `p_base_revision_id`. |
| Identical-page alert | `app_private.apply_identical_wiki_alert` | Archives the target when `current_revision_id` still equals the ids stored on the open alert. It does not rewrite page body. |
| Link rewrite | `app_private.apply_wiki_link_rewrite` and `scripts/wiki-link-rollback.sql` | Stores `old_revision_id` / `new_revision_id`. Rollback refuses when the pointer moved. |
| Import | `app/api/wiki/import/route.ts` | Inserts a revision and moves the pointer. |
| Alerts | `app/api/wiki/alerts/scan/route.ts`, `lib/wiki-alert-scan.ts` | Daily crons in `vercel.json` (`30 14 * * *` and `30 15 * * *`, matching `origin/release/2.2.5`). No save path calls the scan. |
| Body size | `next.config.mjs` | Framework Server Action limit is `260mb`. The old default was 1 MB; the wiki-save work raised it so a large page can still save. |
| Editor chrome | `components/wiki/wiki-edit-mode.tsx`, `components/wiki/wiki-navigation-shell.tsx` | Editor Mode is a client switch. Below the `lg` breakpoint the page tree, that switch, and wiki controls sit in a left `Sheet` (`WikiPagesDrawer`). |
| Permissions | `public.user_has_permission_code` | `wiki.manage` is the non-beta check used by `apply_wiki_reviewed_revision`. |
| Revision grants | `202607280008_wiki_rag_chat.sql` | Authenticated users may select and insert revisions. They may not update them. In-place coalesce has to be a `SECURITY DEFINER` function. |
| Confirm UI | `components/ui/dialog.tsx` | The repo has `Dialog`, not an `AlertDialog` primitive. The leave warning uses `Dialog` with `role="alertdialog"`. |

`feat/retire-beta1` (migration `202612040006`) removes the `beta.1` literal from a fixed set of functions, including `apply_milo_edit`, `apply_identical_wiki_alert`, and `restore_archived_wiki_folder`. This design does not modify or redefine those functions and does not mention `beta.1`.

## Decisions

1. Debounce is **1.6 seconds** after the last edit. Blur of the editor surface and Cmd/Ctrl+S flush immediately. 1.6 s sits inside the requested 1.5–2 s band and is long enough that a burst is one save.
2. The manual **Save Changes** button is removed. The status pill keeps the same fixed corner (`data-milo-avoid="bottom-right"`). **Save tags** is unchanged. `saveWikiPageAction` stays in `app/wiki/actions.ts` untouched so the retire-beta branch can edit that file without overlapping this work. The editor stops calling it.
3. Optimistic concurrency is `wiki_nodes.content_version bigint not null default 0`. A `BEFORE UPDATE` trigger increments it whenever `current_revision_id` changes. In-place coalesce increments it in the same statement, because the pointer does not change and the trigger would not fire.
4. Coalesce window is **10 minutes from `wiki_page_revisions.created_at`**, not from the last keystroke. A continuous session still cuts a new history row every 10 minutes. Anchoring on the last keystroke would let one row grow for hours.
5. Milo reindex does **not** run inside a normal autosave. The open editor posts to `POST /api/wiki/autosave`, not the server action. `revalidatePath("/wiki", "layout")` in that route drops the Next.js cache and does not push a new RSC payload into the editor, so BlockNote stays mounted. A pagehide beacon may set `reindex: true`; the route indexes only after the save commits. Non-editors still read the new revision on the next request.
6. Autosave checks `wiki.manage` only, in SQL and again in the route (and in `autosaveWikiPageAction` if something still calls it). It does not check `beta.1`. After retire-beta lands, that matches Save. Until then, a manager who still lacks `beta.1` can autosave but cannot use the old action. Both behaviors meet in 2.2.5.

## Autosave protocol

The editor posts to `POST /api/wiki/autosave`. `app/wiki/autosave-actions.ts` still exports `autosaveWikiPageAction` with the same checks. Shared helpers live under `lib/`. The route:

1. Requires a signed-in user with `wiki.manage`. Otherwise `{ ok: false, code: "forbidden", retryable: false }`. No redirect.
2. Requires `content-type: application/json` and a same-origin `Sec-Fetch-Site`, or an `Origin` whose host matches the `Host` header or the request URL. Parses blocks only after that and after auth. A non-array is `invalid` (not retryable). UTF-8 size above **32 MB** is `too_large` (not retryable). The app also rejects a request body above 32 MB plus 64 KB before parse. Vercel rejects function bodies over 4.5 MB before this code runs, so a page between 4.5 MB and 32 MB fails at the platform. A 200 KB page still saves. HTTP 413 is not retryable.
3. Computes plain text with `blockNoteToPlainText`.
4. Calls `public.autosave_wiki_page` as the user (so `auth.uid()` is set).
5. On success, `revalidatePath("/wiki", "layout")`. A second request from the same editor session is a success, not a conflict, when the blocks and plain text already match the current revision, or when `editSeq` is older than the sequence stored on that revision. A higher `editSeq` from that same session applies even if `content_version` moved because this session just wrote. A different session still conflicts. Archived pages and non-pages return `not_found` and do not write.

The client controller (`lib/wiki-autosave-controller.ts`):

- Waits 1.6 s after the last `noteChange`. A burst schedules one save.
- Blur and Cmd/Ctrl+S call `flush` and `preventDefault` on the keydown so the browser save dialog does not open.
- One save is in flight per page. Newer content waits. When the flight finishes, the newest content saves immediately if it differs. Older payloads are dropped. The latest content is never dropped.
- Retryable failures (network, 5xx, timeout) back off **1 s, 2 s, 4 s, … capped at 30 s**, with ±20% jitter. The `online` event cancels the wait and flushes immediately.
- `forbidden`, `invalid`, `too_large`, HTTP 413, and `conflict` stop the timer.
- Conflict keeps the local blocks on screen and stops further autosave until the user loads the latest version.

## Status pill

Shown only while Editor Mode can edit the page. It is always mounted in that mode so the corner does not pop in later. Fixed height, wraps at 390 px (`inset-x-3` on small screens, `right-6` from `sm` up). `aria-live="polite"` on the text, not on the buttons.

| State | Text | Extra control |
| --- | --- | --- |
| Clean | Saved | |
| Just saved (about 5 s) | Saved · just now | |
| Debounce or request | Saving… | |
| Browser offline | Offline – retrying | Retry now |
| Retryable server error | Save failed – retrying | Retry now |
| Not retryable | Save failed | The message, no timer |
| Conflict | Someone else changed this page | Copy my changes, Load latest version, link to `#wiki-version-history` |

Copy writes `text/plain` and `text/markdown` (the same plain text from the blocks). Load latest asks for confirmation in a `Dialog`, then `router.refresh()`. The editor `key` includes `content_version`, so the refreshed server payload remounts BlockNote with the saved blocks. The version-history control in `components/wiki/wiki-revisions.tsx` gets `id="wiki-version-history"`.

## Navigation guard

`shouldWarn` is true while a debounce is pending, a save is in flight, a retry is scheduled, or the last save failed or conflicted. It is false when the page is clean.

- `beforeunload` is registered only while `shouldWarn` is true.
- A capture-phase click listener on `document` handles same-origin app links (sidebar, breadcrumbs, the rest of the shell). Modified clicks and `target=_blank` are left alone. The listener flushes, then navigates. A failed flush or a conflict opens the leave dialog instead of navigating.
- `popstate` (browser Back) uses the same flush-then-proceed rule. While the dialog is up, the current URL is pushed back so the editor stays mounted.
- `history.pushState` is wrapped only to notice programmatic `router.push` / `router.replace` that do not come from an anchor. The wrapper starts a flush and replays the history call after success. Next.js may already have updated its internal router state; the click path is the one the shell uses for page changes. Programmatic wiki navigations that go through `router.push` hit the history wrapper.
- Turning Editor Mode off and closing the pages drawer go through the same guard (`lib/wiki-autosave-guard.ts`). The drawer does not unmount the editor. Closing it still flushes, and a failed flush shows the dialog, because that sheet is how Editor Mode is reached on a phone.
- `visibilitychange` hidden and `pagehide` call `flush` best-effort and send the session-end reindex beacon. They do not block the browser.

The leave dialog says the latest changes could not be saved and offers **Stay** and **Leave without saving**. Leave continues the navigation without another save.

## Concurrency and coalesce

`app_private.autosave_wiki_page(p_node_id, p_expected_version, p_blocks, p_plain_text, p_editor_session_id)` is `SECURITY DEFINER` with `search_path = ''`. `public.autosave_wiki_page` is a thin `SECURITY INVOKER` wrapper. Execute is revoked from `public` and `anon`. The definer is granted to `authenticated` and `service_role`. The wrapper is granted to `authenticated`.

The function:

1. Rejects a null `auth.uid()` or a user without `wiki.manage` (`42501` is not used; the function returns `{"ok":false,"code":"forbidden"}` so the client can branch).
2. Locks the `wiki_nodes` row `FOR UPDATE`.
3. Returns `not_found` when the row is missing or is not a page.
4. Returns `conflict` when `content_version` is not `p_expected_version`. No write.
5. Returns `invalid` / `too_large` for bad JSON or size.
6. Otherwise writes, bumps `content_version`, and returns `{ ok, content_version, revision_id, coalesced }`.

Coalesce (update the current revision in place) only when all of these hold:

- The node has a current revision, and that row belongs to this node.
- `created_by` is the signed-in user.
- `editor_session_id` equals the client id.
- `created_at` is within 10 minutes of `now()`.
- The revision id is not referenced.

Otherwise the function inserts a new revision (new id, `editor_session_id` set, `updated_at` null) and moves `current_revision_id`. The trigger bumps `content_version`.

A referenced revision is one that appears in any of:

- `public.milo_edit_proposals` (`base_revision_id`, `applied_revision_id`, `undone_revision_id`)
- `public.milo_edit_audit` (`base_revision_id`, `new_revision_id`)
- `app_private.wiki_link_rewrite_audit` (`old_revision_id`, `new_revision_id`)
- `app_private.wiki_link_rewrite_rollbacks` (`revision_id`)
- `public.wiki_alerts.recommendation` `baseRevisionId` or `canonicalRevisionId` while `status = 'open'`

Those rows assume the revision bytes stay put (Milo undo reads the base row; link-rewrite rollback treats an unchanged pointer as “not edited since apply”; an open identical alert treats the id as proof the body is still the scanned body). The first autosave after one of those references inserts a new revision, so the pointer moves and the older row stays immutable.

The client generates one `editor_session_id` (`crypto.randomUUID()`) each time the editor becomes editable for a page. Leaving Editor Mode, unmounting, or opening another page starts a new id and therefore a new revision.

Restore, import, Milo apply, and link rewrite keep inserting their own revisions. They do not call this function. The new trigger still bumps `content_version` when they move `current_revision_id`, so an open editor conflicts instead of writing over them. Restore still creates a new revision. The old revision remains in history.

In-place coalesce does not move the pointer. A Milo apply that already stored this revision id can still pass its own id check and insert a **new** current revision. The coalesced row stays in history. The trigger bumps `content_version`. The editor's next save conflicts, keeps local text, and does not overwrite Milo. The same is true for restore. An open alert that still names the coalesced id can archive until the next autosave inserts a new id; the reference check makes that next save insert. That one-save race is accepted and covered in the risks.

## Reindex and alerts

Autosave does not call `indexWikiPage` or `scanWikiAlerts`.

`lib/wiki-autosave-reindex.ts` indexes one page the same way `indexWikiPage` does today (admin client, current revision, published flag). It then sets `indexed_content_version` and `knowledge_indexed_at` only if `content_version` is still the version that was indexed.

| When | Behavior |
| --- | --- |
| Successful autosave | No index. `revalidatePath("/wiki", "layout")` only. |
| Interval while the editor is open | Client calls `POST /api/wiki/autosave/reindex` with `{ reason: "interval" }` at most every 5 minutes. The server skips the embed when `knowledge_indexed_at` is newer than 5 minutes or the indexed version already matches. |
| Session end | `pagehide` sends one keepalive POST to `/api/wiki/autosave` with `reindex: true` when a save is still pending, so the index runs after that commit. A clean hide sends `{ reason: "session_end" }` to the reindex route. Tab switch uses `interval` after the flush (the 5-minute throttle applies). `claim_wiki_reindex` stops a second embed while one is in progress. |
| Abandoned tab | `GET/POST /api/wiki/autosave/reindex-stale` on a **15-minute** Vercel Pro cron (`*/15` is valid on Pro; Hobby allows daily only). The alerts-style job gate must be on, then a bearer matching `CRON_SECRET` or `CANOPY_ALERTS_SCAN_SECRET`. Lists at most 20 pages whose `content_version` differs from `indexed_content_version`, status is not archived, and `updated_at` is older than 2 minutes. Index stamps do not move `updated_at`. |

Max staleness:

- **Non-editors:** the next request after the autosave response. Debounce is 1.6 s plus one round trip. No extra cache delay. Typical wait is under 3 seconds after typing stops.
- **Milo, active session:** at most **5 minutes**, and immediately when the session ends cleanly.
- **Milo, crashed tab:** at most **about 20 minutes** (15-minute cron, 2-minute idle gap, schedule slack). A backlog drains at 20 pages per run.
- **Wiki alerts:** unchanged. Still the daily cron only. Autosave never starts a scan.

`indexKnowledgeSource` already skips embeddings when the content hash matches. A repeated session-end call for an unchanged page does not embed again.

## Migration

File: `supabase/migrations/202612040007_wiki_autosave.sql`.

Additive and idempotent:

- `wiki_nodes.content_version bigint not null default 0`
- `wiki_nodes.indexed_content_version bigint null`
- `wiki_nodes.knowledge_indexed_at timestamptz null`
- `wiki_page_revisions.editor_session_id uuid null`
- `wiki_page_revisions.updated_at timestamptz null`
- Trigger `trg_wiki_nodes_bump_content_version` on `BEFORE UPDATE OF current_revision_id`
- `app_private.bump_wiki_content_version`
- `app_private.autosave_wiki_page` and `public.autosave_wiki_page`
- `app_private.list_wiki_pages_needing_reindex` and a `public` invoker wrapper granted to `service_role` only

`search_path` is empty on every new function. Grants are revoked from `public` and `anon` before any grant. No change to the functions listed in the retire-beta note.

Existing rows stay at `content_version` 0 until the next pointer move or autosave. The editor sends the loaded value, so the first save matches.

Rollback file: `supabase/rollbacks/202612040007_wiki_autosave.sql`. Deploy (`deploy.yml`) only runs `supabase db push` on merge to `main`. Rollback is manual: revert the app PR, then run the down file as the database owner. The down file drops the functions, the trigger, and the new columns. Revision rows remain. Bodies that were updated in place stay at their latest coalesced text; dropping `editor_session_id` and `updated_at` does not restore earlier keystrokes, because those keystrokes were never separate rows. `content_version` goes away with the column. No data backfill is required to boot the previous app. The previous app ignores unknown columns only if they are dropped; leaving the columns in place is also safe if the down file is not run. Prefer running it so the next forward migration can add them again.

## Tests

Unit and component tests run under `pnpm test` (the db job excludes `tests/db` unless `CANOPY_DB_TESTS=1`). SQL behavior is a PGlite test registered from both `tests/unit/wiki-autosave-sql.test.ts` and `tests/db/wiki-autosave.test.ts`, so the unit job and the database job both run it. The shared local Supabase on ports 54321–54327 is not reset.

| Case | Target |
| --- | --- |
| No save before 1.5 s of idle; one save after a burst; blur flushes | Controller, fake timers |
| One in flight; a second edit saves once afterward with the latest body | Controller |
| Failure, backoff, then success; `online` flushes immediately | Controller |
| 413 / forbidden / invalid stop the timer | Controller |
| `beforeunload` only while pending or failed | Hook / editor |
| In-app link flush then navigate; confirm dialog when flush fails | Guard |
| Drawer close and Editor Mode off use the guard | Components |
| Stale `content_version` returns conflict and does not write; UI stops and shows the conflict actions | SQL + component |
| Same session inside 10 minutes updates one row; a new session, an 11-minute-old row, or a referenced row inserts | SQL |
| Restore-style pointer move bumps `content_version` and the next autosave conflicts | SQL |
| Autosave module does not call `indexWikiPage`; session end does; a second call inside 5 minutes does not | Reindex helper |
| User without `wiki.manage` gets `forbidden` | SQL |

Numeric targets for the controller tests: idle threshold 1_600 ms; no `save` call at 1_499 ms; one call by 1_600 ms after a three-change burst; backoff sequence base 1_000, 2_000, 4_000 ms before jitter, cap 30_000 ms.

## Measurements

`docs/wiki-autosave/MEASUREMENTS.md` records p50 and p95 over at least 30 runs against a throwaway Postgres on port **55447** (container removed afterward):

- Typical page (a short BlockNote document) and a ~200 KB blocks JSON, coalesce path and new-revision path.
- The old shape (insert revision + update pointer, no `indexWikiPage`) for comparison. Embeddings are not called.
- Revision count for a simulated 10-minute typing session: before, one revision per Save click (assume a click every 30 s → about 20 rows); after, one row per 10-minute window per session (2 rows if the session crosses the window, 1 row if it does not).
- `indexWikiPage` calls in that session: before, one per Save; after, 0 from autosave, plus interval indexes at 5 minutes and one session-end index.

## Screenshots

Playwright, 1440×900 and 390×844, saved under `docs/wiki-autosave/screenshots/`:

- Saved
- Saving…
- Save failed – retrying
- Conflict
- Leave dialog
- Narrow drawer close guard

The screenshot page is `app/dev/wiki-autosave-harness/page.harness.tsx`. Next treats that suffix as a page only when `WIKI_AUTOSAVE_SCREENSHOTS=1` (`next.config.mjs` `pageExtensions`). A normal production build does not compile the route. `notFound()` remains if that variable was set for a production build. Reproduce the screenshots with:

```
WIKI_AUTOSAVE_SCREENSHOTS=1 corepack pnpm exec next dev --port 3007
```

Then open `/dev/wiki-autosave-harness?state=saved` (also `saving`, `failed`, `conflict`, `leave`, `drawer`) at 1440×900 and 390×844. The harness does not use the shared Supabase stack. The status chrome did not change in the second review, so the existing screenshots still match.

## Merge

Parallel branches that land with or before this one: `fix/wiki-alerts-scan`, `fix/wiki-pdf-extract`, `fix/employee-directory`, `feat/retire-beta1`. This branch avoids `app/wiki/actions.ts`. It touches `app/wiki/[[...path]]/page.tsx` to keep the editor key on `node.id` only (a `content_version` key remounts BlockNote after every save). `components/wiki/wiki-editor.tsx` owns the autosave UI. `vercel.json` gains the stale-reindex cron. Trial merges are read-only `git merge-tree` checks, reported with the change.

`deploy.yml` applies `202612040007_wiki_autosave.sql` on merge to `main`. The migration sets `indexed_content_version = content_version` on existing rows so the cron does not re-embed the whole wiki, and indexing columns do not move `wiki_nodes.updated_at`. `*/15 * * * *` is a valid Vercel Pro cron (per-minute schedules are allowed on Pro; Hobby is daily only). Each run indexes at most 20 pages.

The stale route stays inert until Zach sets `CANOPY_ALLOW_PRODUCTION_WIKI_REINDEX=true` (or the staging flag) for the matching Supabase project, the same shape as the alerts scan gate. It then accepts `Authorization: Bearer` equal to `CRON_SECRET` or `CANOPY_ALERTS_SCAN_SECRET` (production sets those to the same value; the alerts route compares the alerts secret). Until the flag and a secret are set, the route returns 403 or 401. Session-end indexing still covers clean exits. Abandoned tabs stay stale until the job is enabled or someone runs **Run Milo Index**. Import and merge previews sign `baseContentVersion` (and the source version on a merge) and reject the apply when it moved. `apply_milo_edit` and the other retire-beta functions are not modified. A stored Milo proposal already blocks in-place coalesce.
