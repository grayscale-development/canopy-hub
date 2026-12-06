NEEDS DB RESET

The seed files changed in this continuation. Reset and seed the **local** database before operator verification. The migration itself did not change in this run. The sandbox cannot write git metadata or launch browsers, Vitest, Docker, or the Next build worker; leave the changes uncommitted for the operator.

Andrew's apparent missing tickets came from selecting **All teams** while **Pending** remained active, then selecting Finance. The two filter dimensions are intentionally retained. Counts now use the exact same matching function as the destination rows; a count under Tickets preserves the selected team, and a count under Teams preserves the selected view. The local REST smoke returned:

```text
Andrew: 1001, 1002, 1003, 1004, 1008, 1010, 1011
Theo: 1003, 1005, 1006, 1007, 1009
```

The smoke also checks direct IT reads of HR messages, suggestions and an actual temporary correction, and rejects an IT call to the HR message RPC. The temporary correction is removed by ID. The only Help Desk security-definer function uses an empty search path and checks the caller's beta and agent permissions and department membership; the message RPC is security invoker. Library navigation is unconditional for signed-in users; the sidebar sections are prevented from shrinking out of view. The local Andrew and Theo fixtures have Settings access. Dates use America/Denver. Browser verification of the Library, hydration, Milo clearance, and screenshots is still required.

## Operator: Windows PowerShell

Use the existing checkout and a local-only `.env.test.local`. `supabase` below is the already-installed 2.67.1 CLI; it must target the local stack. Start the app in a separate terminal with the commands in [DEMO.md](DEMO.md). Set the fake provider and switch flag **before** starting that server.

```powershell
supabase db reset --local
corepack pnpm test:db:seed
node --env-file=.env.test.local scripts/help-desk-privacy-smoke.mjs
corepack pnpm lint
corepack pnpm typecheck
$env:PLAYWRIGHT_SKIP_WEBSERVER = '1'
$env:HELP_DESK_DEMO_SWITCH = '1'
$env:OPENAI_CHAT_MODEL = 'fake-chat'
$env:OPENAI_EMBEDDING_MODEL = 'fake-embedding'
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk.spec.ts --workers=1
node scripts/help-desk-screenshots.mjs
$env:HELP_DESK_MEASURE = '1'
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk-measure.spec.ts --workers=1
```

## Operator: macOS

With the local stack and app already running as described in [DEMO.md](DEMO.md):

```bash
supabase db reset --local
corepack pnpm test:db:seed
node --env-file=.env.test.local scripts/help-desk-privacy-smoke.mjs
corepack pnpm lint
corepack pnpm typecheck
export PLAYWRIGHT_SKIP_WEBSERVER=1
export HELP_DESK_DEMO_SWITCH=1
export OPENAI_CHAT_MODEL=fake-chat
export OPENAI_EMBEDDING_MODEL=fake-embedding
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk.spec.ts --workers=1
node scripts/help-desk-screenshots.mjs
export HELP_DESK_MEASURE=1
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk-measure.spec.ts --workers=1
```

Capture produces `01-inbox-hr-1440`, `02-ticket-1001-suggestion`, `03-editing-suggestion`, `04-ticket-1002-learned`, `05-inbox-it`, `06-ticket-1003-it`, `07-ticket-1003-hr`, and `08-ticket-mobile-390` PNGs in `docs/help-desk/screenshots/`. Inspect the 900, 1440 and 390 px clearance and browser console if the focused test reports a failure. Reset before a rehearsal using [DEMO.md](DEMO.md). The operator's previously reported unrelated Vitest and DB failures remain outside Help Desk scope.
