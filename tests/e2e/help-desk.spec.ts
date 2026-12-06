import { expect, test } from "@playwright/test"
import {
  editAndSendSuggestion,
  resetHelpDesk,
  signInHelpDesk,
} from "./help-desk-helpers"

test.describe.configure({ mode: "serial" })
test.beforeAll(() => resetHelpDesk())
test.afterAll(() => resetHelpDesk())

test("inbox, edits, learning, privacy and Milo clearance", async ({ page }) => {
  await signInHelpDesk(page)
  await expect(
    page.getByRole("link", { name: /Wage garnishment packet — Jordan Hale/ })
  ).toBeVisible()
  await page
    .getByRole("navigation", { name: "Help Desk filters" })
    .getByRole("link", { name: /^Pending/ })
    .click()
  await expect(
    page.getByRole("link", { name: /Waiting on carrier confirmation/ })
  ).toBeVisible()
  await expect(
    page.getByRole("link", { name: /Wage garnishment packet — Jordan/ })
  ).toHaveCount(0)
  await page
    .getByRole("navigation", { name: "Help Desk filters" })
    .getByRole("link", { name: /^All\s/ })
    .first()
    .click()
  await page
    .getByRole("navigation", { name: "Help Desk filters" })
    .getByRole("link", { name: /^Finance/ })
    .click()
  await expect(
    page.getByRole("link", { name: /Payoff wire instructions/ })
  ).toBeVisible()
  await expect(
    page.getByRole("link", { name: /Wage garnishment packet — Jordan/ })
  ).toHaveCount(0)
  await page.goto("/help-desk/1001")
  await page.getByLabel("Status", { exact: true }).selectOption("pending")
  await page.getByLabel("Priority", { exact: true }).selectOption("urgent")
  await page.getByLabel("Type", { exact: true }).fill("Garnishment review")
  await page
    .getByLabel("Assignee", { exact: true })
    .selectOption({ label: "Andrew Bird" })
  await page.getByRole("button", { name: "Save ticket" }).click()
  await page.reload()
  await expect(page.getByLabel("Status", { exact: true })).toHaveValue(
    "pending"
  )
  await expect(page.getByLabel("Priority", { exact: true })).toHaveValue(
    "urgent"
  )
  await expect(page.getByLabel("Type", { exact: true })).toHaveValue(
    "Garnishment review"
  )
  await expect(
    page.getByLabel("Assignee", { exact: true }).locator("option:checked")
  ).toHaveText("Andrew Bird")
  await page.getByLabel("Type", { exact: true }).fill("Garnishment")
  await page.getByRole("button", { name: "Save ticket" }).click()
  await page.getByLabel("Reply visibility").selectOption("internal_note")
  await page.getByLabel("Reply or note", { exact: true }).fill("HR test note")
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect(page.getByText("HR test note")).toBeVisible()
  await editAndSendSuggestion(page)
  await page.goto("/help-desk/1002")
  await expect(
    page.getByText(/Hi Riley, please upload the completed garnishment packet/)
  ).toBeVisible()
  await expect(
    page.getByText(/Learned from Andrew Bird.s edit on #1001/)
  ).toBeVisible()
  for (const width of [900, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    const composer = page
      .locator("form")
      .filter({ has: page.getByLabel("Reply or note", { exact: true }) })
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
    const a = await composer.boundingBox()
    const b = await page.getByRole("button", { name: "Ask Milo" }).boundingBox()
    expect(
      a &&
        b &&
        (a.x + a.width <= b.x ||
          b.x + b.width <= a.x ||
          a.y + a.height <= b.y ||
          b.y + b.height <= a.y)
    ).toBeTruthy()
    const panel = await page
      .locator("aside")
      .filter({
        has: page.getByRole("heading", { name: "Ticket", exact: true }),
      })
      .boundingBox()
    expect(
      panel &&
        b &&
        (panel.x + panel.width <= b.x ||
          b.x + b.width <= panel.x ||
          panel.y + panel.height <= b.y ||
          b.y + b.height <= panel.y)
    ).toBeTruthy()
  }
  await page.getByRole("button", { name: /Switch to Theo Nash/ }).click()
  await expect(page.getByText(/Viewing as Theo Nash/)).toBeVisible()
  await expect(
    page.getByRole("link", { name: /Wage garnishment/ })
  ).toHaveCount(0)
  await page.goto("/help-desk/1003")
  await expect(
    page.getByRole("heading", { name: /Laptop access/ })
  ).toBeVisible()
  await expect(page.getByText(/private benefits question/i)).toHaveCount(0)
  await page.goto("/help-desk/1001")
  await expect(page.getByText(/not found/i).first()).toBeVisible()
})
