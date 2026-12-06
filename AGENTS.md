# Canopy Hub agent rules

## How we work

- Issues use a **For Zach** section (what, why, points, needs), a `---` separator, then **Engineering notes (for Grayscale)**. The board's Owner field is Zach or Grayscale.
- Prepare issue status comments and post them when Zach has approved that action; do not skip status updates. Grayscale records time in the canopy-board time log.
- When CI fails, read the relevant `failure-summary-*` artifact before handoff; use the failed job log for details if the summary is unavailable or incomplete.
- Work on issues of 3 points or less; split larger work into an epic and child issues. Use the v2.2 milestone.
- Branch from `v2.2` and target `v2.2` in the PR. Include `Closes <issue url>` in the PR body. Push, open PRs, and make other outward changes only with Zach's approval for each action.

## Production freeze and release

- Production is 2.2.0 on `main` until 2.2.1 is deployed. Follow `RELEASING.md` for the version bump, release notes, and publishing the note in the wiki after deploy. Do not change production schema, data, deployments, or environment without Zach's go.
- The daily alerts cron ships in `vercel.json` but stays inert until production scan settings are configured after Zach's go on issue 52; see `docs/wiki-duplicates.md`. Do not add production scan settings in feature work.

## QA

- Capture real browser screenshots for new or heavily affected features on desktop and mobile; include Editor Mode on and off when that UI changes. Recapture on the staging preview when staging QA is requested; local-only screenshots are not a substitute.
- Docs-only and pure test or CI changes do not need screenshots.

## Design

- Simplicity first. Reuse the hub2 design system in `components/ui` and existing sidebar and accessory patterns; avoid one-off styling and new chrome.
- Use inline page-name links in Milo and wiki text, without leftover `[n]` markers or raw paths. Keep empty states and pills compact.

## Review notes

From the wiki move tracker review. Apply these on the next similar change.

- A fixed-height header cannot use a wrapping breadcrumb. `BreadcrumbList` wraps (`flex-wrap`, `wrap-break-word`). At 390px the current page title breaks onto a second line and sits beside the header actions. Keep that crumb `whitespace-nowrap` and `truncate`, and look at the phone header before calling the layout done.
- The department filter lists teams that have items. Pin Unassigned first only while it has items, and do not default the page to an empty Unassigned list. The send picker still lists every department.
- Load crawl flags (`needs_recheck`, `missing_from_crawl`) and show them. A focus refresh that hashes only `version` misses a re-seed, because the seed does not bump `version`.
- Escape CSV formula characters before quoting, including a `=`, `+`, `-`, or `@` after leading whitespace.
- An optimistic row has to match the RPC. Sending to Unassigned clears `department_title_snapshot`.
- Page a PostgREST read with a unique order (`created_at`, `id`). `created_at` alone can skip or repeat rows past 1,000.
- Re-check an external href against the allowlist on the client. A database check is not enough for the rendered link.
- Persist filter picks under `wiki-move-filters:<userId>`. Skip read and write when the user id is missing or blank so we do not share a `wiki-move-filters:` key. Treat bad JSON, missing fields, and an unknown status as no saved picks. Catch quota and private-mode errors so storage cannot break the page.
- When changing a filter default, update every parse path. A leftover occupancy fallback (`defaultDepartmentId`) on popstate or an empty URL will quietly restore Unassigned after the page default has moved to All.

From the canopy production monthly review. Apply these on the next similar change.

- A refresh hook must be gated on its own source/status check, never nested in an unrelated set such as `DASHBOARD_SNAPSHOT_SOURCES`.
- Any PostgREST RPC refresh in data-sync wraps `retryOnceOnTimeout`, because `set_config('statement_timeout')` inside a function does not raise the authenticator's 8s cap.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
