# Local Help Desk demo

Use this branch and local Supabase only. Install dependencies with `corepack pnpm install`, and configure the existing local Supabase URL, anonymous key, and service-role key in the local environment files using the repository's normal setup. Never use hosted credentials. Start and seed the local stack:

```powershell
npx --yes supabase@2.67.1 start
npx --yes supabase@2.67.1 db reset --local
corepack pnpm test:db:seed
$env:HELP_DESK_DEMO_SWITCH = '1'
$env:OPENAI_CHAT_MODEL = 'fake-chat'
$env:OPENAI_EMBEDDING_MODEL = 'fake-embedding'
corepack pnpm dev
```

Open `http://127.0.0.1:3000/login` and use the local Help Desk demo login. Seeded users are `andrew.bird@canopy.test` (HR and Finance), `theo.nash@canopy.test` (IT), `maya.hart@canopy.test` (HR), and `quinn.patel@canopy.test` (Finance). Passwords follow the existing test-password convention: `CANOPY_TEST_PASSWORD` if set, otherwise the repository's test default. If using a custom password, set `HELP_DESK_DEMO_PASSWORD` in the server environment to the same value for the switch. The switch is available only to Andrew and Theo, only with the flag enabled, outside production, and against local Supabase.

Reset the demo before each rehearsal. This replaces the numbered demo tickets and resets the four demo users; it does not reset the entire database:

```powershell
node --env-file=.env.test.local --import tsx scripts/help-desk-demo-reset.ts
```

The reset refuses non-local Supabase unless its explicit staging override is set. Do not use that override for this local-only demo. Run the browser checks and screenshots outside the sandbox after the reset, with the flags above set:

```powershell
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk.spec.ts --workers=1
node scripts/help-desk-screenshots.mjs
```

The browser tests reset the demo fixtures before and after their run. They require local app and Supabase URLs. Email, phone, and API are source labels on seeded tickets; no external messages are sent.
