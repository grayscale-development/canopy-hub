# Local Help Desk demo

This is a local demo only. It is not merged to `main` and is never deployed to Hub production. The account switch works only under `next dev` against local Supabase (it is disabled when `NODE_ENV` or `VERCEL_ENV` is production, or the Supabase URL is not local).

## Ready-made demo machine (Windows DESKTOP-1C0UTPK)

The checkout is `C:\Users\ZachBrown\help-desk-demo` (branch `v2.3-help-desk`). Local Supabase runs in Docker Desktop. If `supabase start` reports a container-name conflict with an old `canopy-hub-sync` container, the local `supabase/config.toml` there already uses `project_id = "canopy-help-desk"` (skip-worktree, not committed). `supabase` below can be run as `npx --yes supabase@2.67.1`. Open `http://127.0.0.1:3000/login` on that machine.

## Fresh setup

Use only this checkout, local Supabase on `http://127.0.0.1:54321`, and the local app. The commands below assume the Supabase CLI 2.67.1, Docker, Node, Corepack, dependencies, and Playwright Chromium are already installed. Configure `.env.test.local` with the existing local Supabase values; do not print credentials. Set `CANOPY_TEST_PASSWORD` in that file only if using a custom local test password. For account switching, start the server with the same value in `HELP_DESK_DEMO_PASSWORD` if the password differs from the test default.

In PowerShell, from this folder:

```powershell
supabase start
supabase db reset --local
corepack pnpm test:db:seed
$env:HELP_DESK_DEMO_SWITCH = '1'
$env:OPENAI_CHAT_MODEL = 'fake-chat'
$env:OPENAI_EMBEDDING_MODEL = 'fake-embedding'
node --env-file=.env.test.local node_modules/next/dist/bin/next dev
```

On macOS, from this folder:

```bash
supabase start
supabase db reset --local
corepack pnpm test:db:seed
export HELP_DESK_DEMO_SWITCH=1
export OPENAI_CHAT_MODEL=fake-chat
export OPENAI_EMBEDDING_MODEL=fake-embedding
node --env-file=.env.test.local node_modules/next/dist/bin/next dev
```

The server must be started with those flags; changing a test shell does not change an already-running server. Open `http://127.0.0.1:3000/login` and sign in as `andrew.bird@canopy.test` (HR and Finance). The header switches between Andrew and `theo.nash@canopy.test` (IT) on the server. Maya and Quinn are seeded as agents. The local switch is disabled in production and against non-local Supabase.

Before each rehearsal, run this in a second terminal on Windows or macOS:

```bash
node --env-file=.env.test.local --import tsx scripts/help-desk-demo-reset.ts
```

This replaces only the numbered demo tickets and their conversation, suggestions and corrections, and resets the demo accounts. It refuses non-local Supabase. Andrew has tickets in every view, including Unassigned, My Open and On Hold. The seeded or learned suggestion appears on the initial ticket page; with the fake provider no model request is made. Follow [REHEARSAL.md](REHEARSAL.md) for the spoken script. The browser tests and screenshot capture also reset the fixtures; do not run them during a rehearsal. Captures are written to `docs/help-desk/screenshots/`. Email, phone and API are seeded source labels; no external messages are sent.

Operator validation and capture commands are in [HANDOFF.md](HANDOFF.md).
