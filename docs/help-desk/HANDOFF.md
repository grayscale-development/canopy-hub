# Help Desk continuation run 5

Changes are local and uncommitted. The operator reported 6/7 browser tests passing on 16401cc and reviewed the previous captures. This continuation has not run browser tests, screenshots, lint, formatting, or typecheck: the sandbox cannot start child processes or browsers.

The ticket panel now keeps the returned saved values and shows **Saved**. Its old uncontrolled fields were reset by React to stale defaults, and the browser test also raced against another POST. The test now waits for the panel confirmation and checks all fields before and after reload.

The ticket page now renders the stored or learned suggestion on the server. A real configured provider may refresh it asynchronously; the fake or missing provider does not issue a refresh. When an agent sends an applied suggestion, its exact displayed text is saved for the existing correction RPC. The fixture reset adds an IT suggestion for 1003, assigns 1004 to Andrew, unassigns 1008, and adds Finance ticket 1012 so Andrew's On Hold view is also populated. The original learning and privacy conversations remain unchanged. Inbox names stay on one line.

Screenshot capture uses 1440 × 900 desktop defaults and viewport-sized images, with 900 and 390 variants. It waits for the suggestion text. Existing screenshots predate this change.

Files changed:

- `app/help-desk/[id]/page.tsx`, `conversation.tsx`, and new `ticket-form.tsx`: server-rendered suggestion and controlled ticket fields.
- `app/help-desk/actions.ts`, `suggestion-actions.ts`, and `page.tsx`: saved fields, suggestion snapshot and optional refresh, and inbox spacing.
- `lib/help-desk-initial-suggestion.ts` (new) and `lib/ai/provider.ts`: deterministic first paint and provider detection.
- `tests/setup/help-desk-fixtures.ts`, `tests/e2e/help-desk.spec.ts`, and `tests/e2e/help-desk-screenshots.spec.ts`: fixtures and regression/capture checks.
- `docs/help-desk/DEMO.md`, `REHEARSAL.md`, `HANDOFF.md`, and `screenshots/README.md`: rehearsal, reset, and capture instructions.

## Operator steps

Use this checkout, the existing local Supabase, and the local app at `http://127.0.0.1:3000`. **A full database reset and migrations are not needed**, but the targeted demo fixture reset is needed once to apply the changed assignments, new ticket, and IT suggestion. It deletes the numbered demo tickets and their messages, suggestions, and corrections, and resets demo accounts. It refuses a non-local Supabase URL. Do not reset during a rehearsal.

In a separate PowerShell terminal from this checkout:

```powershell
node --env-file=.env.test.local --import tsx scripts/help-desk-demo-reset.ts
npx prettier --write 'app/help-desk/[id]/page.tsx' 'app/help-desk/[id]/conversation.tsx' 'app/help-desk/[id]/ticket-form.tsx' 'app/help-desk/page.tsx' 'app/help-desk/actions.ts' 'app/help-desk/suggestion-actions.ts' 'lib/help-desk-initial-suggestion.ts' 'lib/ai/provider.ts' 'tests/setup/help-desk-fixtures.ts' 'tests/e2e/help-desk.spec.ts' 'tests/e2e/help-desk-screenshots.spec.ts'
npx eslint 'app/help-desk/[id]/page.tsx' 'app/help-desk/[id]/conversation.tsx' 'app/help-desk/[id]/ticket-form.tsx' 'app/help-desk/page.tsx' 'app/help-desk/actions.ts' 'app/help-desk/suggestion-actions.ts' 'lib/help-desk-initial-suggestion.ts' 'lib/ai/provider.ts' 'tests/setup/help-desk-fixtures.ts' 'tests/e2e/help-desk.spec.ts' 'tests/e2e/help-desk-screenshots.spec.ts'
corepack pnpm typecheck
corepack pnpm exec vitest run tests/unit/help-desk-fixtures.test.ts tests/unit/help-desk-suggestions.test.ts
$env:PLAYWRIGHT_SKIP_WEBSERVER = '1'
$env:HELP_DESK_DEMO_SWITCH = '1'
$env:OPENAI_CHAT_MODEL = 'fake-chat'
$env:OPENAI_EMBEDDING_MODEL = 'fake-embedding'
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk.spec.ts --workers=1
node scripts/help-desk-screenshots.mjs
```

The running server itself must have been started with the local demo switch and fake provider described in [DEMO.md](DEMO.md); setting the test terminal variables does not change it. The tests and screenshot script each reset the demo fixtures before and after their run. Run the targeted reset again before a rehearsal if any manual changes were made.

Confirm all seven browser tests, including the JavaScript-disabled first-paint checks for the seeded 1001 reply, learned 1002 reply, and IT-only 1003 reply. Check every Andrew view has a row; Finance plus Pending remains empty. Verify all four saved fields remain correct before and after reload. Review the new screenshots at 1440, 900, and 390 pixels, particularly the filled suggestion and single-line names at 1024–1440 pixels, and confirm Milo clearance. Capture and inspect a 1024-pixel inbox manually as the scripted variants do not include it. If a check fails, retain its error context and screenshot. The previously reviewed images and 6/7 result do not verify this continuation.
