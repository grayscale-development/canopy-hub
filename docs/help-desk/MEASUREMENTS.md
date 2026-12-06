# Local measurements

Measurements are pending an outside-sandbox run after the database reset. Use the fake provider and a local app. Each page sample is browser Navigation Timing `responseStart - startTime`; suggestion latency runs from ticket navigation until the suggestion's Edit button is visible, so it includes navigation, hydration, the action, and persistence. These are local observations, not production benchmarks.

| Metric                               | Samples |     p50 |     p95 |
| ------------------------------------ | ------: | ------: | ------: |
| List page server response            |      20 | pending | pending |
| Ticket page server response          |      20 | pending | pending |
| Fake-provider suggestion, end to end |      20 | pending | pending |

```powershell
$env:HELP_DESK_DEMO_SWITCH = '1'
$env:OPENAI_CHAT_MODEL = 'fake-chat'
$env:OPENAI_EMBEDDING_MODEL = 'fake-embedding'
$env:HELP_DESK_MEASURE = '1'
node --env-file=.env.test.local node_modules/@playwright/test/cli.js test tests/e2e/help-desk-measure.spec.ts --workers=1
```

Record the printed values and machine details here after the operator runs the command.
