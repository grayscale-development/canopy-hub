# Retire the beta.1 permission

Approved by Zach on 4 Dec 2026, 3:35 PM America/Phoenix. This document is the design. Code that follows it lives on `feat/retire-beta1`. Nothing here connects to staging or production, sends a message, or touches other worktrees.

Ships in combined release 2.2.5 with the three other pending branches. This branch does not bump `package.json` and does not add a release note.

## Goal

Every signed-in Hub user can view the wiki (published content only, the same rule viewers already have), use Milo, and see every Library nav link. Editing stays gated by `wiki.manage` exactly as today. Admin gates stay as they are: `settings.access`, `permissions.access`, `advanced-settings.*`, `ai.settings.access`, `feedback.manage`, `data-sync.run`, `department-directory.edit`, and the rest.

## Confirmed decisions

- Milo turns on for every signed-in user. Embedded iframes still get no second launcher.
- Library nav always shows Canopy Wiki (`/wiki/1`), Learning Hub (`/wiki/2`), and Nano Wiki (`/wiki/3`, "Coming soon").
- The home "Canopy Wiki" card always links to `/wiki/1`.
- The Milo / AI settings page needs `ai.settings.access` only. Drop the "Beta 1" request fallback. The settings shell still requires `settings.access`, and the AI settings actions still require `settings.access` and `ai.settings.access`.
- A route that checked only `beta.1` requires a signed-in user and keeps its current login redirect or 401. A route that checked `beta.1` and `wiki.manage` keeps the `wiki.manage` check and its current 403, redirect, or error.

## Inventory

Production read-only, 4 Dec 2026, plus `origin/main` `281899a`.

The `beta.1` row ("Beta 1") has 32 holders. Those 32 users are exactly the `wiki.manage` holders. 336 of 368 users lack it. There are 0 `permission_requests` for it. No RLS policy names `beta.1`. Wiki reads are `wiki.manage` or `app_private.wiki_node_is_visible_to_viewer(id)` on `wiki_nodes`, `wiki_page_revisions`, and `wiki_assets`.

Ten database functions contain the literal `'beta.1'`. Their production `pg_get_functiondef` output and execute grants are the source of truth (`docs/retire-beta1/prod-beta1-functions-20261204.sql`, copied from the read-only dump). Where a repo migration differs, the new definitions follow that file.

Read and visibility:

- `app_private.milo_can_access_wiki_node`
- `app_private.milo_visible_non_storage_source_ids`
- `app_private.milo_gap_counts`
- `public.milo_can_access_knowledge_source`
- `public.match_wiki_tags`
- `app_private.consume_wiki_tag_suggestion_rate`
- `app_private.record_wiki_tag_suggestion`

Writes (beta and `wiki.manage`):

- `app_private.apply_milo_edit`
- `app_private.apply_identical_wiki_alert`
- `public.restore_archived_wiki_folder`

`consume_wiki_tag_suggestion_rate` and `record_wiki_tag_suggestion` already require `wiki.manage`. They keep that check.

App gates that name `BETA_1_PERMISSION`, `beta.1`, or `canAccessBeta1` are listed in the design below. Historical migrations that mention `beta.1` stay untouched. The new migration replaces the live function bodies.

## Design

### Application

Remove every `beta.1` check. Do not reorganize unrelated code. Delete `BETA_1_PERMISSION` from `lib/permission-codes.ts`.

Signed-in only (drop the beta check, keep the existing auth failure):

- `app/wiki/layout.tsx` and `app/wiki/[[...path]]/page.tsx` no longer redirect to `/home`. They still redirect to `/login` when signed out. `canManageWiki` still comes from `wiki.manage` and still drives `WikiEditModeProvider`.
- `app/api/wiki/search` always searches wiki pages and assets and wiki tags for a signed-in user. The old non-beta filter goes away.
- `app/api/wiki/tag-suggestions` GET, `app/api/wiki/assets/[assetId]` GET, and `app/api/wiki/chat` (GET, POST, DELETE), `chat/rating`, `chat/flag`, and `chat/stop` stay signed-in.
- `lib/milo/mcp/tools.ts` tag search stays signed-in.
- `app/layout.tsx` sets `canUseMilo` for every signed-in user who is not in an iframe.
- `components/app-sidebar.tsx` and `components/app-sidebar-library-nav.tsx` always render the three Library links.
- `lib/home-resources.ts` and `app/home/page.tsx` always link Canopy Wiki to `/wiki/1`.

Keep `wiki.manage`, drop only beta:

- `app/wiki/move/page.tsx` (no beta redirect; missing `wiki.manage` is still not found)
- `app/wiki/actions.ts`, `app/wiki/tags/manage/actions.ts`
- `app/api/wiki/upload`, `import`, `reindex`, `alerts/apply`, `chat/card-action`
- `app/api/wiki/assets/[assetId]` POST and DELETE
- `app/api/wiki/tag-suggestions` POST

Settings:

- `app/settings/page.tsx` redirects to `/settings/milo` when the user has `ai.settings.access`.
- `app/settings/[section]/page.tsx` opens the Milo page on `ai.settings.access`. The missing-permission prompt uses the page's own permission, never "Beta 1".
- `app/settings/actions.ts` `getAiSettingsClient` and `app/api/settings/knowledge-index/status` require `settings.access` and `ai.settings.access`.

Milo context:

- `lib/milo/user-context.ts` drops `beta.1` from the capability codes. The instructions already say a user without `wiki.manage` cannot edit. No prompt text names beta. Wiki visibility for a non-manager stays published-only because the SQL functions still require `wiki.manage` or `wiki_node_is_visible_to_viewer`.

### Migration

`supabase/migrations/202612040006_retire_beta1.sql`. This prefix is reserved. Do not use another one.

The migration is idempotent.

1. `create table if not exists app_private.beta1_holders_backup_20261204 (user_id uuid primary key, granted_at timestamptz)`. Enable RLS. No policies. `revoke all` from `public`, `anon`, and `authenticated`. Insert current `beta.1` holders from `user_permissions.created_at`. `on conflict do nothing` so a re-run keeps the first backup.
2. `create or replace` each of the ten functions from the production file with only the beta term removed. Security definer or invoker, `search_path`, volatility, language, and the rest of the body stay the same.
   - Read paths: replace `user_has_permission_code(<uid>, 'beta.1')` with `<uid> is not null`. Where that check is redundant with an existing `<uid> is null` guard, delete the beta term instead of writing it twice.
   - `app_private.milo_visible_non_storage_source_ids` stores that signed-in check as the `beta` column, so `/settings/ai` stays `ai.settings.access` and `/wiki` becomes signed-in. The other permission columns stay.
   - `public.milo_can_access_knowledge_source`: the `/settings/ai` branch is `ai.settings.access` only. The `/wiki` branch is `auth.uid() is not null`.
   - Write paths, plus the two tag-suggestion functions that already require `wiki.manage`: drop the beta term and keep `wiki.manage`.
   - `milo_gap_counts` keeps `settings.access`, `ai.settings.access`, and `wiki.manage`.
   - Re-apply the execute grants from the production dump. Revoke execute from `public` and `anon`. Grant `service_role` only where the dump grants it.
3. Delete `permission_requests`, then `user_permissions`, then the `permissions` row for `beta.1`. Each delete matches zero rows when the permission is already gone.

`tests/setup/seed-local-supabase.ts` stops creating and granting `beta.1`. The standard seed user has no permission codes. The wiki manager seed user keeps `wiki.manage` only.

### Rollback

`docs/retire-beta1/ROLLBACK.sql`, same idea as `docs/employee-directory/ROLLBACK.sql` on `fix/employee-directory`.

- Insert `permissions` `('Beta 1', 'beta.1')` if missing.
- Re-grant `user_permissions` from `app_private.beta1_holders_backup_20261204`, including `granted_at` as `created_at`.
- `create or replace` all ten functions verbatim from the production dump, then re-apply those grants.
- Leave the backup table in place so a second rollback still has the holders.

Prove it on a throwaway Postgres (port 55446), not the shared stack on 54321–54327: apply the up migration, apply the rollback, and diff `pg_get_functiondef` against the production dump. The diff is empty. Then remove the throwaway database.

### Tests

Update tests that seeded or asserted `beta.1` so they assert the new behavior. Do not delete the coverage.

Vitest:

- A signed-in user with no permissions can load the wiki layout and page (no redirect), wiki search, tag-suggestion GET, a published asset GET, and chat.
- That user is still denied, with the same 403, redirect, or error as today, on upload, import, alerts apply, reindex, card-action apply, wiki actions (create, update, archive, move, tag manage), and restore of an archived folder.
- `WikiEditModeProvider` gets `canManageWiki` false and hides editing.
- The sidebar renders all three Library links with no permission. The Milo launcher is available with no permission. The AI settings page requires `ai.settings.access` only.
- Home resources always use `/wiki/1`.

Database tests (`tests/db`, the command in `.github/workflows/test.yml`):

- A non-manager authenticated user sees only published wiki nodes, revisions, and assets.
- `milo_can_access_wiki_node` and `milo_can_access_knowledge_source` are true for a published page and false for draft and archived pages when the caller is not a manager.
- `apply_milo_edit`, `apply_identical_wiki_alert`, and `restore_archived_wiki_folder` still reject non-managers.
- `anon` still gets nothing.
- The `beta.1` permission row is absent after the migration.

`tests/security/supabase-hardening.test.ts` keeps its historical snapshot of the October function, and also checks that the new migration's ten function bodies do not grant access through `beta.1`.

### Screenshots

Playwright against this worktree's dev server on port 3004, desktop 1440×900 and phone 390×844, for a `wiki.manage` editor and for a signed-in user with no permissions:

- `/home`: Library links and the Milo launcher.
- `/wiki/1` and one published page.
- The non-editor also opens a draft page URL (not found) and has no enabled Editor Mode switch.

Save the images under `docs/retire-beta1/screenshots/`. Use a throwaway Supabase or Postgres on ports that are not 54321–54327 and not 3000–3003. Do not reset the shared local stack.

## What merge applies

`.github/workflows/deploy.yml` runs on push to `main`. After release checks it runs `supabase db push --linked --include-all --yes`, which applies `202612040006_retire_beta1.sql` to production. That deletes the permission row and replaces the ten functions. There is no data in the wiki itself to migrate. The backup table keeps the 32 holder ids for the rollback.

## Rollback steps

Promote the previous Vercel deploy, then run `docs/retire-beta1/ROLLBACK.sql`. That restores the permission, the 32 holders, and the old function bodies. The backup table is not dropped.

## Out of scope

- Version bump and `docs/releases/2.2.5.md` (the release owner does that when the combined release ships).
- Push, pull request, comments, merge, deploy.
- Connections to staging or production.
- Any other worktree or the shared Supabase ports.

## Second review

Verdict: ship.

Nits: doc wording fixed in `docs/milo-knowledge-access.md` so the coverage bullet says a signed-in user with no permissions. The hardening test is text-only. Live coverage is `tests/db/retire-beta1.test.ts`.

Residual: Milo chat has no per-user quota (pre-existing, follow-up).
