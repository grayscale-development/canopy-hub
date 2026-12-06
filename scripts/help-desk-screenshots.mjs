import { spawnSync } from "node:child_process"

const result = spawnSync(
  process.execPath,
  [
    "--env-file=.env.test.local",
    "node_modules/@playwright/test/cli.js",
    "test",
    "tests/e2e/help-desk-screenshots.spec.ts",
    "--workers=1",
  ],
  {
    stdio: "inherit",
    env: {
      ...process.env,
      HELP_DESK_CAPTURE: "1",
      HELP_DESK_DEMO_SWITCH: "1",
      OPENAI_CHAT_MODEL: "fake-chat",
      HELP_DESK_DEMO_ALLOW_REMOTE: "",
    },
  }
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
