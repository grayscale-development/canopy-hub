# Local measurements

Measured 2026-12-06 ~10:05 AM MST on Windows DESKTOP-1C0UTPK, `next dev` (Turbopack, not a production build), local Supabase in Docker, fake chat provider, commit after d6f7658. Use the fake provider and a local app. Each page sample is browser Navigation Timing `responseStart - startTime`; suggestion latency runs from ticket navigation until the suggestion's Edit button is visible, so it includes navigation, hydration, the action, and persistence. These are local observations, not production benchmarks.

| Metric                               | Samples |     p50 |     p95 |
| ------------------------------------ | ------: | ------: | ------: |
| List page server response            |      20 | 353.3 ms | 372.3 ms |
| Ticket page server response          |      20 | 302.7 ms | 361.0 ms |
| Fake-provider suggestion, end to end |      20 | 821.3 ms | 929.9 ms |

```powershell
$env:HELP_DESK_DEMO_SWITCH = '1'
$env:OPENAI_CHAT_MODEL = 'fake-chat'
$env:OPENAI_EMBEDDING_MODEL = 'fake-embedding'
$env:HELP_DESK_MEASURE = '1'
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk-measure.spec.ts --workers=1
```

Dev-server numbers include on-demand compilation overhead; a production build will be faster. The suggestion row is navigation + hydration + render, not model time (the fake provider returns immediately).
