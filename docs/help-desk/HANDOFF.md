NEEDS DB RESET

The migration changed after the local database was last reset. The sandbox can reach the database TCP port, but no PostgreSQL client is installed. Reset and reseed outside the sandbox before testing the new message RPC:

```powershell
npx --yes supabase@2.67.1 db reset --local
corepack pnpm test:db:seed
```

The sandbox also rejects child process creation (`spawn EPERM`) for the Next dev server and the Vitest runner. Run these outside it, from this clone after the reset:

```powershell
corepack pnpm lint
corepack pnpm typecheck
corepack pnpm test
node scripts/run-db-tests.mjs
corepack pnpm build
$env:HELP_DESK_DEMO_SWITCH = '1'
$env:OPENAI_CHAT_MODEL = 'fake-chat'
$env:OPENAI_EMBEDDING_MODEL = 'fake-embedding'
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk.spec.ts --workers=1
node scripts/help-desk-screenshots.mjs
$env:HELP_DESK_MEASURE = '1'
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk-measure.spec.ts --workers=1
```

Local git metadata is read-only inside this sandbox: `git add` failed creating `.git/index.lock`. Commit the reviewed changes outside the sandbox. The existing commit is `ecf102c`; all continuation changes remain uncommitted. See [DEMO.md](DEMO.md) and [REHEARSAL.md](REHEARSAL.md) for the demo flow.

Validation inside the sandbox: lint and typecheck passed; the build compiled but its TypeScript worker hit `spawn EPERM`. Vitest and the DB runner hit the same restriction. `node scripts/help-desk-security-smoke.mjs` passed an offline migration, RLS, and atomic-correction smoke, and `node --env-file=.env.test.local scripts/help-desk-privacy-smoke.mjs` passed against the pre-reset local database with real HR and IT sessions. The Playwright specs were discovered, but browser runs, screenshots, and measurements remain pending.
