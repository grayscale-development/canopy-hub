import { execFileSync } from "node:child_process"
import { expect, type Page } from "@playwright/test"

export function resetHelpDesk() {
  execFileSync(
    process.execPath,
    [
      "--env-file=.env.test.local",
      "--import",
      "tsx",
      "scripts/help-desk-demo-reset.ts",
    ],
    {
      stdio: "inherit",
      env: { ...process.env, HELP_DESK_DEMO_ALLOW_REMOTE: "" },
    }
  )
}

export async function signInHelpDesk(page: Page) {
  if (
    !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(
      process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3000"
    )
  )
    throw new Error("Help Desk browser tests require a local app")
  await page.goto("/login")
  await page.getByLabel("Email").fill("andrew.bird@canopy.test")
  await page
    .getByLabel("Password")
    .fill(process.env.CANOPY_TEST_PASSWORD ?? "canopy-test-password")
  await page.getByRole("button", { name: "Sign in to Help Desk demo" }).click()
  await expect(page).toHaveURL(/\/home$/)
  await page.goto("/help-desk")
  await expect(page.getByRole("heading", { name: "Help Desk" })).toBeVisible()
}

export async function editAndSendSuggestion(page: Page) {
  await page.goto("/help-desk/1001")
  await expect(
    page.getByText(
      "Please send the completed garnishment packet to payroll so we can process the order."
    )
  ).toBeVisible()
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await page
    .getByLabel("Reply or note", { exact: true })
    .fill(
      "Hi Jordan, please upload the completed garnishment packet in the employee portal under Pay → Garnishments. HR will confirm with payroll within 1 business day."
    )
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect(
    page.getByText("Saved. Help Desk will use your wording next time.")
  ).toBeVisible()
}
