import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  editAndSendSuggestion,
  resetHelpDesk,
  signInHelpDesk,
} from "./help-desk-helpers"

test.setTimeout(120_000)
test.beforeEach(() => resetHelpDesk())
test.afterAll(() => resetHelpDesk())

async function checkFilterCounts(page: Page) {
  const filters = page.getByRole("navigation", { name: "Help Desk filters" })
  const links = await filters.getByRole("link").all()
  const destinations = await Promise.all(
    links.map(async (link) => ({
      href: await link.getAttribute("href"),
      count: Number((await link.innerText()).trim().split(/\s+/).at(-1)),
    }))
  )
  for (const { href, count } of destinations) {
    expect(href).toBeTruthy()
    expect(Number.isFinite(count)).toBeTruthy()
    await page.goto(href!)
    await expect(page.locator("tbody tr")).toHaveCount(count)
  }
}

test("inbox filters retain the other selection and counts match destinations", async ({
  page,
}) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error" && /hydrat/i.test(message.text()))
      errors.push(message.text())
  })
  await signInHelpDesk(page)
  for (const name of ["Canopy Wiki", "Learning Hub", "Newsletters"]) {
    await expect(page.getByRole("link", { name, exact: true })).toBeVisible()
  }
  await expect(
    page.getByRole("link", { name: "Settings", exact: true })
  ).toBeVisible()
  const views = page.getByRole("region", { name: "Ticket views" })
  const teams = page.getByRole("region", { name: "Teams" })
  await expect(page.locator("tbody tr")).toHaveCount(8)
  for (const link of await views.getByRole("link").all()) {
    expect(Number((await link.innerText()).trim().split(/\s+/).at(-1))).toBeGreaterThan(0)
  }
  await views.getByRole("link", { name: /^Unassigned\s+\d+$/ }).click()
  await expect(page).toHaveURL(/view=unassigned&dept=all/)
  await expect(page.getByRole("link", { name: /Waiting on carrier confirmation/ })).toBeVisible()
  await views.getByRole("link", { name: /^My Open\s+\d+$/ }).click()
  await expect(page).toHaveURL(/view=my_open&dept=all/)
  await expect(page.getByRole("link", { name: /Payoff wire instructions/ })).toBeVisible()
  await views.getByRole("link", { name: /^On Hold\s+\d+$/ }).click()
  await expect(page).toHaveURL(/view=on_hold&dept=all/)
  await expect(page.getByRole("link", { name: /Invoice review on hold/ })).toBeVisible()
  await views.getByRole("link", { name: /^Pending\s+\d+$/ }).click()
  await expect(page).toHaveURL(/view=pending&dept=all/)
  await expect(
    views.getByRole("link", { name: /^Pending\s+\d+$/ })
  ).toHaveAttribute("aria-current", "page")
  await expect(
    page.getByRole("link", { name: /Waiting on carrier confirmation/ })
  ).toBeVisible()
  await teams.getByRole("link", { name: /^Finance\s+\d+$/ }).click()
  await expect(page).toHaveURL(/view=pending&dept=finance/)
  await expect(page.locator("tbody tr")).toHaveCount(0)
  await views.getByRole("link", { name: /^All\s+\d+$/ }).click()
  await expect(page).toHaveURL(/view=all&dept=finance/)
  await expect(
    page.getByRole("link", { name: /Payoff wire instructions/ })
  ).toBeVisible()
  await expect(page.locator("tbody tr")).toHaveCount(3)
  await checkFilterCounts(page)
  await page.goto("/help-desk?view=pending&dept=all")
  await checkFilterCounts(page)
  await page.goto("/help-desk/1001")
  await expect(
    page.getByRole("heading", { name: /Wage garnishment/ })
  ).toBeVisible()
  await expect(
    page.getByRole("button", { name: "Edit", exact: true })
  ).toBeVisible()
  expect(errors).toEqual([])
})

test("ticket fields persist after reload", async ({ page }) => {
  await signInHelpDesk(page)
  await page.goto("/help-desk/1001")
  await expect(
    page.getByRole("button", { name: "Edit", exact: true })
  ).toBeVisible()
  await page.getByLabel("Status", { exact: true }).selectOption("pending")
  await page.getByLabel("Priority", { exact: true }).selectOption("urgent")
  await page.getByLabel("Type", { exact: true }).fill("Garnishment review")
  await page
    .getByLabel("Assignee", { exact: true })
    .selectOption({ label: "Andrew Bird" })
  await page.getByRole("button", { name: "Save ticket" }).click()
  await expect(page.locator("aside").getByRole("status")).toHaveText("Saved")
  const expectSavedFields = async () => {
    await expect(page.getByLabel("Status", { exact: true })).toHaveValue("pending")
    await expect(page.getByLabel("Priority", { exact: true })).toHaveValue("urgent")
    await expect(page.getByLabel("Type", { exact: true })).toHaveValue("Garnishment review")
    await expect(
      page.getByLabel("Assignee", { exact: true }).locator("option:checked")
    ).toHaveText("Andrew Bird")
  }
  await expectSavedFields()
  await page.reload()
  await expectSavedFields()
})

test("public reply and internal note persist", async ({ page }) => {
  await signInHelpDesk(page)
  await page.goto("/help-desk/1001")
  await page
    .getByLabel("Reply or note", { exact: true })
    .fill("Public test reply")
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect(
    page.locator("article").filter({ hasText: "Public test reply" })
  ).toBeVisible()
  await page.getByLabel("Reply visibility").selectOption("internal_note")
  await page.getByLabel("Reply or note", { exact: true }).fill("HR test note")
  await page.getByRole("button", { name: "Send", exact: true }).click()
  await expect(
    page.locator("article").filter({ hasText: "HR test note" })
  ).toBeVisible()
  await page.reload()
  await expect(
    page.locator("article").filter({ hasText: "Public test reply" })
  ).toBeVisible()
  await expect(
    page.locator("article").filter({ hasText: "HR test note" })
  ).toBeVisible()
})

test("an edited suggestion teaches the next similar ticket", async ({
  page,
  browser,
  baseURL,
}) => {
  await signInHelpDesk(page)
  const noJs = await browser.newContext({
    baseURL,
    storageState: await page.context().storageState(),
    javaScriptEnabled: false,
  })
  try {
    const firstPaint = await noJs.newPage()
    await firstPaint.goto("/help-desk/1001")
    await expect(firstPaint.getByRole("region", { name: "Suggested reply" })).toContainText(
      "Please send the completed garnishment packet to payroll"
    )
    await editAndSendSuggestion(page)
    await firstPaint.goto("/help-desk/1002")
    await expect(firstPaint.getByRole("region", { name: "Suggested reply" })).toContainText(
      "Hi Riley, please upload the completed garnishment packet"
    )
    await expect(firstPaint.getByText(/Learned from Andrew Bird.s edit on #1001/)).toBeVisible()
  } finally {
    await noJs.close()
  }
  await page.goto("/help-desk/1002")
  await expect(
    page.getByText(/Hi Riley, please upload the completed garnishment packet/)
  ).toBeVisible()
  await expect(
    page.getByText(/Learned from Andrew Bird.s edit on #1001/)
  ).toBeVisible()
})

test("IT sees only its part of a shared ticket", async ({ page, browser, baseURL }) => {
  await signInHelpDesk(page)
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
  const noJs = await browser.newContext({
    baseURL,
    storageState: await page.context().storageState(),
    javaScriptEnabled: false,
  })
  try {
    const firstPaint = await noJs.newPage()
    await firstPaint.goto("/help-desk/1003")
    await expect(firstPaint.getByRole("region", { name: "Suggested reply" })).toContainText(
      "IT is preparing your laptop for pickup"
    )
    await expect(firstPaint.getByText(/private benefits question/i)).toHaveCount(0)
  } finally {
    await noJs.close()
  }
  await page.goto("/help-desk/1001")
  await expect(page.getByText(/not found/i).first()).toBeVisible()
})

async function scrollClearOfMilo(target: Locator) {
  await expect(target).toBeVisible()
  await target.evaluate((element) => {
    const scroller = element.closest("main")
    if (!scroller) throw new Error("Help Desk scroll container is missing")
    const offset =
      element.getBoundingClientRect().bottom -
      scroller.getBoundingClientRect().bottom +
      120
    scroller.scrollBy({ top: offset, behavior: "instant" })
  })
}

async function expectClearOf(target: Locator, overlay: Locator) {
  await expect(target).toBeVisible()
  await expect(overlay).toBeVisible()
  await expect(overlay).toBeInViewport()
  const a = await target.boundingBox()
  const b = await overlay.boundingBox()
  expect(a, "target has a bounding box").not.toBeNull()
  expect(b, "Milo overlay has a bounding box").not.toBeNull()
  if (!a || !b) return
  expect(
    a.x + a.width <= b.x ||
      b.x + b.width <= a.x ||
      a.y + a.height <= b.y ||
      b.y + b.height <= a.y
  ).toBeTruthy()
}

test("composer and ticket panel clear Milo and its hint", async ({ page }) => {
  await signInHelpDesk(page)
  await page.goto("/help-desk/1001")
  const composer = page
    .locator("form")
    .filter({ has: page.getByLabel("Reply or note", { exact: true }) })
  const panel = page
    .locator("aside")
    .filter({ has: page.getByRole("heading", { name: "Ticket", exact: true }) })
  const launcher = page.getByRole("button", { name: "Ask Milo" })
  const hint = page
    .getByRole("status")
    .filter({ hasText: "Milo lives here now" })
  await expect(launcher).toBeVisible()
  await expect(hint).toBeVisible()
  for (const width of [1440, 900, 390]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(launcher).toBeInViewport()
    await expect(hint).toBeInViewport()
    for (const target of [composer, panel]) {
      await scrollClearOfMilo(target)
      for (const overlay of [launcher, hint]) {
        await expectClearOf(target, overlay)
      }
    }
  }
})

test("mobile composer and ticket panel clear the Milo launcher", async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  try {
    const page = await context.newPage()
    await signInHelpDesk(page)
    await page.goto("/help-desk/1001")
    const launcher = page.getByRole("button", { name: "Ask Milo" })
    await expect(launcher).toBeVisible()
    const targets = [
      page
        .locator("form")
        .filter({ has: page.getByLabel("Reply or note", { exact: true }) }),
      page.locator("aside").filter({
        has: page.getByRole("heading", { name: "Ticket", exact: true }),
      }),
    ]
    for (const target of targets) {
      await scrollClearOfMilo(target)
      await expectClearOf(target, launcher)
    }
  } finally {
    await context.close()
  }
})
