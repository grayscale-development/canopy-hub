import { expect, test } from "@playwright/test"
import { resetHelpDesk, signInHelpDesk } from "./help-desk-helpers"

test.skip(
  process.env.HELP_DESK_CAPTURE !== "1",
  "Run the screenshot script explicitly"
)
for (const [name, width, height] of [
  ["desktop", 1440, 900],
  ["mobile", 390, 844],
] as const) {
  test(`capture ${name} Help Desk demo`, async ({ page }) => {
    resetHelpDesk()
    await page.setViewportSize({ width, height })
    await signInHelpDesk(page)
    const capture = async (scene: string) =>
      page.screenshot({
        path: `docs/help-desk/screenshots/${name}-${scene}.png`,
        fullPage: true,
      })
    await capture("inbox-hr")
    await page.goto("/help-desk/1001")
    await expect(
      page.getByRole("button", { name: "Edit", exact: true })
    ).toBeVisible()
    await capture("ticket-suggestion")
    await page.getByRole("button", { name: "Edit", exact: true }).click()
    await page
      .getByLabel("Reply or note", { exact: true })
      .fill(
        "Hi Jordan, please upload the completed garnishment packet in the employee portal under Pay → Garnishments. HR will confirm with payroll within 1 business day."
      )
    await capture("edit-in-progress")
    await page.getByRole("button", { name: "Send", exact: true }).click()
    await expect(
      page.getByText("Saved. Help Desk will use your wording next time.")
    ).toBeVisible()
    await page.goto("/help-desk/1002")
    await expect(
      page.getByText(/Hi Riley, please upload the completed garnishment packet/)
    ).toBeVisible()
    await capture("learned-suggestion")
    await page.getByRole("button", { name: /Switch to Theo Nash/ }).click()
    await expect(
      page.getByRole("link", { name: /LOS password reset/ })
    ).toBeVisible()
    await capture("inbox-it")
    await page.goto("/help-desk/1003")
    await expect(
      page.getByRole("heading", { name: /Laptop access/ })
    ).toBeVisible()
    await capture("shared-ticket-it")
  })
}
test.afterAll(() => resetHelpDesk())
