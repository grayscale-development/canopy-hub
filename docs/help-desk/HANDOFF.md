# Help Desk continuation run 4

The operator already reset and seeded the local database and reported seven Help Desk browser tests: two passed and five failed. This continuation changes no migration or seed; another database reset is not required. All changes are local and uncommitted because this sandbox cannot write Git metadata or start test, browser, build, or Docker processes.

## Changes and findings

- The filter links already preserve the other selection. The test previously looked for a pending ticket that was also present in the All view, allowing it to click Finance before Pending finished navigating. It now waits for the URL and active view, and checks that changing status retains Finance.
- Ticket Status, Priority, Assignee, and Type now have explicit, separate labels and control IDs. The composer already had explicit labels for Reply visibility and Reply or note. The ticket-field test waits for the save response before reloading.
- The reply failure occurred **after reload**. The earlier text assertions could match the text still in the textarea, so the test could reload while sends were in flight. The test now waits for each message in a conversation article before reloading. The composer disables its controls during a send to avoid overwriting a pending edit. The server action awaits the message RPC and revalidates the ticket; the invoker RPC and existing policies permit the authorized public reply and first-reply update. No RPC or RLS change was made. The exact failure still needs browser confirmation.
- The ticket page reserves at least 96px plus the bottom safe area for Milo. The clearance tests now scroll the actual Help Desk `main` container instead of `window`, and separately identify missing target and launcher boxes. The mobile snapshot showed the launcher, but did not identify which bounding box was null; the corrected test needs a rerun. Screenshot capture now includes the bottom of the ticket at 1440px, 900px, and 390px, and waits for the Andrew account switch before navigating.
- The local demo password sign-in goes directly to Help Desk. The helper no longer visits Home, whose pre-existing HowWeWorkDialog hydration error is outside this work. Staging password sign-in still goes to Home.
- Code review of the two previously passing flows found that suggestion editing still submits the suggestion ID and records the correction, and that the IT switch and department-scoped reads and policies are unchanged. These are code-reading conclusions, not new test results.

## Operator rerun

Use the existing local Supabase and the already-running local app at `http://127.0.0.1:3000`. The app must have been started with the local demo switch and fake model settings described in [DEMO.md](DEMO.md). Run these in a separate PowerShell terminal from this checkout:

```powershell
npx prettier --write 'app/help-desk/[id]/page.tsx' 'app/help-desk/[id]/conversation.tsx' 'app/login/staging-password-sign-in.tsx' 'tests/e2e/help-desk-helpers.ts' 'tests/e2e/help-desk.spec.ts' 'tests/e2e/help-desk-screenshots.spec.ts' 'app/globals.css'
npx eslint app/help-desk app/login/staging-password-sign-in.tsx tests/e2e/help-desk-helpers.ts tests/e2e/help-desk.spec.ts tests/e2e/help-desk-screenshots.spec.ts
corepack pnpm typecheck
$env:PLAYWRIGHT_SKIP_WEBSERVER = '1'
$env:HELP_DESK_DEMO_SWITCH = '1'
$env:OPENAI_CHAT_MODEL = 'fake-chat'
$env:OPENAI_EMBEDDING_MODEL = 'fake-embedding'
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk.spec.ts --workers=1
node scripts/help-desk-screenshots.mjs
```

The browser test resets the local demo fixtures before each test and after the suite; screenshot capture also resets them. Do not run either during a rehearsal. Confirm all seven tests, including the two previously passing flows, and inspect the actual ticket page at 1440px, 900px and 390px: scroll the conversation and Ticket panel to their ends and verify Milo and its hint do not cover them. Inspect `09-ticket-bottom-1440.png`, `09-ticket-bottom-900.png`, and `09-ticket-bottom-390.png` and the other generated captures in `docs/help-desk/screenshots/`. If a test fails, retain its error context and screenshot; for a missing mobile box, the assertion now says whether the target or Milo overlay was missing.

The previous local privacy smoke returned Andrew 1001, 1002, 1003, 1004, 1008, 1010, 1011 and Theo 1003, 1005, 1006, 1007, 1009. No privacy smoke, browser, lint, formatter, typecheck, or build was run in this continuation.
