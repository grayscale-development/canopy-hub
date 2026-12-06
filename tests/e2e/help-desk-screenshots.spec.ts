import { expect, test } from "@playwright/test"
import { resetHelpDesk, signInHelpDesk } from "./help-desk-helpers"

test.skip(
  process.env.HELP_DESK_CAPTURE !== "1",
  "Run the screenshot script explicitly"
)
test.beforeEach(() => resetHelpDesk())
test.afterAll(() => resetHelpDesk())
test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })

test("capture the Help Desk demo", async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 1440, height: 900 })
  await signInHelpDesk(page)
  const capture = async (name: string) => {
    const suggestion = page.getByRole("region", { name: "Suggested reply" })
    if (await suggestion.count()) {
      await expect(suggestion.locator("p").first()).toHaveText(/\S/)
      await expect(suggestion).not.toContainText("Preparing suggestion")
    }
    if (name.endsWith("-1440")) {
      expect(page.viewportSize()).toEqual({ width: 1440, height: 900 })
    }
    await page.screenshot({
      path: `docs/help-desk/screenshots/${name}.png`,
    })
  }
  await capture("01-inbox-hr-1440")
  await page.goto("/help-desk/1001")
  await expect(
    page.getByRole("button", { name: "Edit", exact: true })
  ).toBeVisible()
  await capture("02-ticket-1001-suggestion")
  await expect(page.getByRole("button", { name: "Ask Milo" })).toBeVisible()
  for (const width of [1440, 900]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.getByRole("button", { name: "Ask Milo" })).toBeInViewport()
    await page.locator("main").evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await capture(`09-ticket-bottom-${width}`)
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  await page
    .getByLabel("Reply or note", { exact: true })
    .fill(
      "Hi Jordan, please upload the completed garnishment packet in the employee portal under Pay → Garnishments. HR will confirm with payroll within 1 business day."
    )
  await capture("03-editing-suggestion")
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect(
    page.getByText("Saved. Help Desk will use your wording next time.")
  ).toBeVisible()
  await page.goto("/help-desk/1002")
  await expect(
    page.getByText(/Hi Riley, please upload the completed garnishment packet/)
  ).toBeVisible()
  await capture("04-ticket-1002-learned")
  await page.getByRole("button", { name: /Switch to Theo Nash/ }).click()
  await expect(
    page.getByRole("link", { name: /LOS password reset/ })
  ).toBeVisible()
  await capture("05-inbox-it")
  await page.goto("/help-desk/1003")
  await expect(
    page.getByRole("heading", { name: /Laptop access/ })
  ).toBeVisible()
  await expect(page.getByText(/private benefits question/i)).toHaveCount(0)
  await capture("06-ticket-1003-it")
  await page.getByRole("button", { name: /Switch to Andrew Bird/ }).click()
  await expect(page.getByText(/Viewing as Andrew Bird/)).toBeVisible()
  await page.goto("/help-desk/1003?dept=hr")
  await expect(page.getByText(/private benefits question/i)).toBeVisible()
  await capture("07-ticket-1003-hr")
  const mobile = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    const mobilePage = await mobile.newPage()
    await signInHelpDesk(mobilePage)
    await mobilePage.goto("/help-desk/1001")
    await expect(
      mobilePage.getByRole("heading", { name: /Wage garnishment/ })
    ).toBeVisible()
    await expect(
      mobilePage.getByRole("button", { name: "Ask Milo" })
    ).toBeInViewport()
    const suggestion = mobilePage.getByRole("region", { name: "Suggested reply" })
    await expect(suggestion.locator("p").first()).toHaveText(/\S/)
    await expect(suggestion).not.toContainText("Preparing suggestion")
    await mobilePage.screenshot({
      path: "docs/help-desk/screenshots/08-ticket-mobile-390.png",
    })
    await mobilePage.locator("main").evaluate((element) => {
      element.scrollTop = element.scrollHeight
    })
    await mobilePage.screenshot({
      path: "docs/help-desk/screenshots/09-ticket-bottom-390.png",
    })
  } finally {
    await mobile.close()
  }
})
