import fs from "node:fs"
import path from "node:path"

import AxeBuilder from "@axe-core/playwright"
import { expect, test, type Page } from "@playwright/test"

import { serviceWiki, signInAsSeededUser } from "./wiki-reviewed-helpers"

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^"|"$/g, "")
    }
  }
}

loadEnvFile(path.resolve(process.cwd(), ".env.test.local"))
loadEnvFile(path.resolve(process.cwd(), ".env.local"))

const MANAGER = "wiki-manager@canopy.test"
const STANDARD = "standard@canopy.test"
const SCREENSHOT_DIR = "/Users/zach/git-other/wiki-move-screens/local"
const FORMULA_URL = "https://drive.google.com/file/d/wiki-move-e2e-formula/view"

type MoveItem = {
  id: string
  title: string
  department_id: string | null
  department_title_snapshot: string | null
}

test.describe.configure({ mode: "serial", timeout: 120_000 })

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
})

function supabase() {
  return serviceWiki()
}

async function departmentId(title: string) {
  const { data, error } = await supabase()
    .from("support_directory_sections")
    .select("id,title")
    .eq("kind", "department")
    .eq("title", title)
    .maybeSingle()
  if (error || !data?.id) {
    throw new Error(`Directory department "${title}" was not found.`)
  }
  return String(data.id)
}

async function todoItems(department: string) {
  const id = await departmentId(department)
  const { data, error } = await supabase()
    .from("wiki_move_items")
    .select("id,title,department_id,department_title_snapshot")
    .eq("department_id", id)
    .eq("status", "todo")
    .order("title")
  if (error || !data?.length) {
    throw new Error(`No To do items for ${department}.`)
  }
  const items = data as MoveItem[]
  const counts = new Map<string, number>()
  for (const item of items) {
    counts.set(item.title, (counts.get(item.title) ?? 0) + 1)
  }
  return items.filter((item) => counts.get(item.title) === 1)
}

async function restoreItem(item: MoveItem) {
  const client = supabase()
  const events = await client
    .from("wiki_move_events")
    .delete()
    .eq("item_id", item.id)
  if (events.error) throw new Error("Could not clean wiki move events.")
  const update = await client
    .from("wiki_move_items")
    .update({
      status: "todo",
      hub_node_id: null,
      reason: null,
      decision_note: null,
      decided_by: null,
      decided_at: null,
      needs_recheck: false,
      department_id: item.department_id,
      department_title_snapshot: item.department_title_snapshot,
      department_source: "seed",
      department_changed_by: null,
      department_changed_at: null,
    })
    .eq("id", item.id)
  if (update.error) throw new Error("Could not restore the wiki move item.")
}

async function signIn(page: Page, email: string) {
  await signInAsSeededUser(page, email)
}

async function openMove(page: Page, query = "dept=unassigned") {
  await page.goto(`/wiki/move?${query}`)
  await expect(
    page.getByRole("heading", { name: "Wiki move", level: 1 })
  ).toBeVisible({ timeout: 60_000 })
}

async function openItem(page: Page, item: MoveItem) {
  const dept = item.department_id ?? "unassigned"
  await openMove(page, `dept=${dept}&q=${encodeURIComponent(item.title)}`)
  await expect(
    page.getByRole("button", { name: `Mark moved: ${item.title}`, exact: true })
  ).toBeVisible()
}

async function expectClean(page: Page, label: string) {
  await page.evaluate(async () => {
    const pending = document.getAnimations().filter((animation) => {
      const timing = animation.effect?.getTiming?.()
      return (
        timing?.iterations !== Infinity && animation.playState !== "finished"
      )
    })
    await Promise.all(
      pending.map((animation) => animation.finished.catch(() => undefined))
    )
  })
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze()
  const serious = results.violations.filter((violation) =>
    ["serious", "critical"].includes(violation.impact ?? "")
  )
  expect(
    serious,
    `${label}: ${serious.map((violation) => violation.id).join(", ")}`
  ).toEqual([])
}

async function expectNoHorizontalScroll(page: Page) {
  const extra = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  )
  expect(extra).toBeLessThanOrEqual(1)
}

async function capture(page: Page, name: string) {
  if (process.env.WIKI_MOVE_SCREENSHOTS !== "1") return
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const sizes = [
    ["desktop-1440", { width: 1440, height: 900 }],
    ["phone-390", { width: 390, height: 844 }],
  ] as const
  for (const [label, size] of sizes) {
    await page.setViewportSize(size)
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, `${label}-${name}.png`),
    })
  }
}

test("wiki managers see the page and the header link", async ({ page }) => {
  await signIn(page, MANAGER)
  await page.goto("/wiki")
  await expect(page.getByRole("link", { name: "Wiki move" })).toBeVisible({
    timeout: 60_000,
  })
  await page.getByRole("link", { name: "Wiki move" }).click()
  await expect(page).toHaveURL(/\/wiki\/move/)
  await expect(
    page.getByRole("heading", { name: "Wiki move", level: 1 })
  ).toBeVisible()
  await expect(
    page.getByText(
      "Open each item, then mark it moved, not needed, or send it to the right team."
    )
  ).toBeVisible()
  await expect(
    page.getByRole("navigation").getByText("Wiki move")
  ).toBeVisible()
})

test("users without wiki.manage cannot open the page or see the link", async ({
  page,
}) => {
  await signIn(page, STANDARD)
  await page.goto("/wiki")
  await expect(
    page.getByRole("link", { name: "Wiki", exact: true })
  ).toBeVisible({
    timeout: 60_000,
  })
  await expect(page.getByRole("link", { name: "Wiki move" })).toHaveCount(0)
  await page.goto("/wiki/move")
  await expect(
    page.getByRole("heading", {
      name: "This link is out of date or the page was removed",
    })
  ).toBeVisible()
  await expect(page.getByRole("link", { name: "Wiki move" })).toHaveCount(0)
  await expect(page.getByRole("button", { name: /Mark moved:/ })).toHaveCount(0)
})

test("marks an item moved and undoes it", async ({ page }) => {
  const [item] = await todoItems("Training")
  if (!item) throw new Error("Training has no unique To do item.")
  try {
    await signIn(page, MANAGER)
    await openItem(page, item)
    await page
      .getByRole("button", { name: `Mark moved: ${item.title}`, exact: true })
      .click()
    const dialog = page.getByRole("dialog", { name: "Mark moved" })
    await expect(dialog.getByRole("button", { name: "Save" })).toBeEnabled()
    await dialog.getByRole("button", { name: "Save" }).click()
    await expect(page.getByText("Marked moved")).toBeVisible()
    await expect(
      page.getByRole("button", {
        name: `Mark moved: ${item.title}`,
        exact: true,
      })
    ).toHaveCount(0)
    await page.getByRole("button", { name: "Undo" }).click()
    await expect(page.getByText("Undone")).toBeVisible()
    await expect(
      page.getByRole("button", {
        name: `Mark moved: ${item.title}`,
        exact: true,
      })
    ).toBeVisible()
  } finally {
    await restoreItem(item)
  }
})

test("requires a note when Not needed is Other", async ({ page }) => {
  const item = (await todoItems("Training"))[1]
  if (!item) throw new Error("Training needs a second unique To do item.")
  try {
    await signIn(page, MANAGER)
    await openItem(page, item)
    await page
      .getByRole("button", { name: `Not needed: ${item.title}`, exact: true })
      .click()
    const dialog = page.getByRole("dialog", { name: "Not needed" })
    await expect(dialog).toBeVisible()
    const save = dialog.getByRole("button", { name: "Save" })
    await expect(save).toBeDisabled()
    await dialog.getByRole("radio", { name: "Other (note required)" }).click()
    await expect(save).toBeDisabled()
    await dialog
      .getByRole("textbox", { name: "Note", exact: true })
      .fill("No longer used")
    await expect(save).toBeEnabled()
    await save.click()
    await expect(page.getByText("Marked not needed")).toBeVisible()
    await page.getByRole("button", { name: "Undo" }).click()
    await expect(
      page.getByRole("button", {
        name: `Not needed: ${item.title}`,
        exact: true,
      })
    ).toBeVisible()
  } finally {
    await restoreItem(item)
  }
})

test("sending an item shows Moved from on the receiving team", async ({
  page,
}) => {
  const item = (await todoItems("Training"))[2]
  if (!item) throw new Error("Training needs a third unique To do item.")
  try {
    await signIn(page, MANAGER)
    await openItem(page, item)
    await page
      .getByRole("button", {
        name: `Send to another team: ${item.title}`,
        exact: true,
      })
      .click()
    const dialog = page.getByRole("dialog", { name: "Send to another team" })
    await dialog.getByRole("combobox", { name: "Department" }).click()
    await page
      .getByRole("option", { name: "Human Resources", exact: true })
      .click()
    await dialog.getByRole("button", { name: "Save" }).click()
    await expect(page.getByText("Sent to Human Resources")).toBeVisible()
    await page.getByRole("combobox", { name: "Department" }).click()
    await page
      .getByRole("option", { name: "Human Resources", exact: true })
      .click()
    await page.getByRole("combobox", { name: "Status" }).click()
    await page.getByRole("option", { name: "Recently moved in" }).click()
    await expect(page.getByText(/Moved from Training/)).toBeVisible()
    await expect(page).toHaveURL(/status=recent/)
    await page.getByRole("button", { name: "Undo" }).click()
    await expect(page.getByText("Undone")).toBeVisible()
    await expect(page.getByText(/Moved from Training/)).toHaveCount(0)
  } finally {
    await restoreItem(item)
  }
})

test("a stale version tells the manager to use Change", async ({ page }) => {
  const item = (await todoItems("Training"))[3]
  if (!item) throw new Error("Training needs a fourth unique To do item.")
  const other = await page.context().newPage()
  try {
    await signIn(page, MANAGER)
    await openItem(page, item)
    await openItem(other, item)
    await page
      .getByRole("button", { name: `Mark moved: ${item.title}`, exact: true })
      .click()
    await page
      .getByRole("dialog", { name: "Mark moved" })
      .getByRole("button", { name: "Save" })
      .click()
    await expect(page.getByText("Marked moved")).toBeVisible()
    await other
      .getByRole("button", { name: `Not needed: ${item.title}`, exact: true })
      .click()
    await other
      .getByRole("radio", { name: "Outdated or no longer accurate" })
      .click()
    await other
      .getByRole("dialog", { name: "Not needed" })
      .getByRole("button", { name: "Save" })
      .click()
    await expect(
      other.getByText("This changed since; use Change.", { exact: true })
    ).toBeVisible()
  } finally {
    await other.close()
    await restoreItem(item)
  }
})

test("exports the current filter and escapes formula text", async ({
  page,
}) => {
  const dept = await departmentId("Training")
  const inserted = await supabase()
    .from("wiki_move_items")
    .insert({
      source_key: `e2e-formula-${Date.now()}`,
      source: "training_wiki",
      title: "=1+1",
      url: FORMULA_URL,
      item_type: "gdrive_file",
      old_pages: ["E2E"],
      department_id: dept,
      department_title_snapshot: "Training",
      department_source: "seed",
      status: "todo",
    })
    .select("id")
    .single()
  if (inserted.error || !inserted.data?.id) {
    throw new Error("Could not insert the CSV fixture.")
  }
  try {
    await signIn(page, MANAGER)
    await openMove(page, `dept=${dept}&q=${encodeURIComponent("=1+1")}`)
    await expect(page.getByText("=1+1", { exact: true })).toBeVisible()
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: "Export CSV" }).click(),
    ])
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Phoenix",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date())
    const year = parts.find((part) => part.type === "year")?.value
    const month = parts.find((part) => part.type === "month")?.value
    const day = parts.find((part) => part.type === "day")?.value
    expect(download.suggestedFilename()).toBe(
      `wiki-move-training-${year}-${month}-${day}.csv`
    )
    const file = await download.path()
    expect(file).toBeTruthy()
    const csv = fs.readFileSync(file!, "utf8")
    expect(csv.startsWith("item,url,department")).toBe(true)
    expect(csv).toContain("'=1+1")
    expect(csv).not.toContain("\n=1+1")
  } finally {
    await supabase().from("wiki_move_items").delete().eq("id", inserted.data.id)
  }
})

test("keeps filters in the URL across reload and back", async ({ page }) => {
  const dept = await departmentId("Training")
  await signIn(page, MANAGER)
  await openMove(
    page,
    `dept=${dept}&source=reverse_wiki&status=all&q=filter-check`
  )
  await expect(page.getByRole("combobox", { name: "Source" })).toHaveText(
    "Reverse wiki"
  )
  await expect(page.getByRole("combobox", { name: "Status" })).toHaveText("All")
  await expect(page.getByLabel("Search")).toHaveValue("filter-check")
  await page.reload()
  await expect(page).toHaveURL(/source=reverse_wiki/)
  await expect(page).toHaveURL(/status=all/)
  await expect(page).toHaveURL(/q=filter-check/)
  await expect(page.getByLabel("Search")).toHaveValue("filter-check")
  await page.getByRole("combobox", { name: "Status" }).click()
  await page.getByRole("option", { name: "To do", exact: true }).click()
  await expect(page).not.toHaveURL(/status=/)
  await page.goBack()
  await expect(page.getByRole("combobox", { name: "Status" })).toHaveText("All")
  await expect(page).toHaveURL(/status=all/)
})

test("phone toasts sit below the header and above Ask Milo", async ({
  page,
}) => {
  const item = (await todoItems("Training"))[4]
  if (!item) throw new Error("Training needs a fifth unique To do item.")
  try {
    await signIn(page, MANAGER)
    await page.setViewportSize({ width: 390, height: 844 })
    await openItem(page, item)
    await page
      .getByRole("button", { name: `Mark moved: ${item.title}`, exact: true })
      .click()
    await page
      .getByRole("dialog", { name: "Mark moved" })
      .getByRole("button", { name: "Save" })
      .click()
    const toast = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "Marked moved" })
    await expect(toast).toBeVisible()
    await expect
      .poll(async () => {
        const toastBox = await toast.boundingBox()
        const headerBox = await page.locator("header").boundingBox()
        const miloBox = await page
          .getByRole("button", { name: "Ask Milo" })
          .boundingBox()
        if (!toastBox || !headerBox || !miloBox) return "missing"
        const belowHeader = toastBox.y >= headerBox.y + headerBox.height - 1
        const aboveMilo = toastBox.y + toastBox.height <= miloBox.y + 1
        return belowHeader && aboveMilo ? "clear" : "overlap"
      })
      .toBe("clear")
    await page.getByRole("button", { name: "Undo" }).click()
    await expect(page.getByText("Undone")).toBeVisible()
  } finally {
    await restoreItem(item)
  }
})

test("list and dialogs have no serious axe violations", async ({ page }) => {
  await signIn(page, MANAGER)
  for (const viewport of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    await page.setViewportSize({
      width: viewport.width,
      height: viewport.height,
    })
    await openMove(page)
    await expect(
      page.getByRole("button", { name: /Mark moved:/ }).first()
    ).toBeVisible()
    const bar = page.getByRole("progressbar")
    await expect(bar).toBeVisible()
    const barBox = await bar.boundingBox()
    expect(barBox?.height ?? 0).toBeGreaterThanOrEqual(6)
    const valueAlign = await page
      .getByRole("combobox", { name: "Department" })
      .locator("[data-slot='select-value']")
      .evaluate((element) => getComputedStyle(element).textAlign)
    expect(["left", "start"]).toContain(valueAlign)
    if (viewport.width === 390) {
      await expectNoHorizontalScroll(page)
      const header = page.locator("header")
      const crumb = header.locator("[aria-current='page']")
      const crumbBox = await crumb.boundingBox()
      const moveLink = header.locator("a", { hasText: "Wiki move" })
      const linkBox = await moveLink.boundingBox()
      expect(crumbBox?.height ?? 99).toBeLessThan(24)
      expect(linkBox?.height ?? 99).toBeLessThan(44)
      expect((crumbBox?.x ?? 0) + (crumbBox?.width ?? 0)).toBeLessThanOrEqual(
        (linkBox?.x ?? 0) + 1
      )
      expect(await crumb.innerText()).toBe("Wiki move")
      const box = await page
        .getByRole("button", { name: /Mark moved:/ })
        .first()
        .boundingBox()
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(39)
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(39)
    }
    await expectClean(page, `${viewport.name} list`)

    const openDialog = async (button: RegExp, dialogName: string) => {
      await page.getByRole("button", { name: button }).first().click()
      const dialog = page.getByRole("dialog", { name: dialogName })
      await expect(dialog).toBeVisible()
      if (viewport.width === 390) {
        const box = await dialog.boundingBox()
        expect(box?.x ?? -1).toBeGreaterThanOrEqual(-1)
        expect(box?.y ?? -1).toBeGreaterThanOrEqual(-1)
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(
          viewport.width + 1
        )
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(
          viewport.height + 1
        )
        await expectNoHorizontalScroll(page)
      }
      await expectClean(page, `${viewport.name} ${dialogName}`)
      await page.keyboard.press("Escape")
      await expect(page.getByRole("dialog")).toHaveCount(0)
    }

    await openDialog(/Mark moved:/, "Mark moved")
    await openDialog(/Not needed:/, "Not needed")
    await openDialog(/Send to another team:/, "Send to another team")
  }
})

test("captures desktop and phone review screenshots", async ({ page }) => {
  test.skip(
    process.env.WIKI_MOVE_SCREENSHOTS !== "1",
    "Set WIKI_MOVE_SCREENSHOTS=1 to write review screenshots."
  )
  const [item] = await todoItems("Training")
  if (!item) throw new Error("Training has no unique To do item.")
  const hr = await departmentId("Human Resources")
  try {
    await signIn(page, MANAGER)
    await openMove(page)
    await expect(
      page.getByRole("button", { name: /Mark moved:/ }).first()
    ).toBeVisible()
    await capture(page, "default-list")

    await page.setViewportSize({ width: 1440, height: 900 })
    await page
      .getByRole("button", { name: /Mark moved:/ })
      .first()
      .click()
    await expect(page.getByRole("dialog", { name: "Mark moved" })).toBeVisible()
    await capture(page, "dialog-moved")
    await page.keyboard.press("Escape")

    await page.setViewportSize({ width: 1440, height: 900 })
    await page
      .getByRole("button", { name: /Not needed:/ })
      .first()
      .click()
    await expect(page.getByRole("dialog", { name: "Not needed" })).toBeVisible()
    await capture(page, "dialog-not-needed")
    await page.keyboard.press("Escape")

    await page.setViewportSize({ width: 1440, height: 900 })
    await page
      .getByRole("button", { name: /Send to another team:/ })
      .first()
      .click()
    await expect(
      page.getByRole("dialog", { name: "Send to another team" })
    ).toBeVisible()
    await capture(page, "dialog-send")
    await page.keyboard.press("Escape")

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`/wiki/move?dept=${hr}`)
    await expect(
      page.getByText("Nothing left for Human Resources.")
    ).toBeVisible()
    await capture(page, "empty-state")

    await page.setViewportSize({ width: 1440, height: 900 })
    await openItem(page, item)
    await page
      .getByRole("button", { name: `Mark moved: ${item.title}`, exact: true })
      .click()
    await page
      .getByRole("dialog", { name: "Mark moved" })
      .getByRole("button", { name: "Save" })
      .click()
    await expect(page.getByText("Marked moved")).toBeVisible()
    await expect(page.locator("[data-slot=dialog-overlay]")).toHaveCount(0)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await capture(page, "toast-undo")
    await expect(page.getByText("Marked moved")).toBeHidden({ timeout: 20_000 })
    await page.getByRole("combobox", { name: "Status" }).click()
    await page.getByRole("option", { name: "Done", exact: true }).click()
    await expect(
      page.getByRole("button", { name: `Change: ${item.title}`, exact: true })
    ).toBeVisible()
    await capture(page, "done-row")

    await restoreItem(item)
    await page.setViewportSize({ width: 1440, height: 900 })
    await openItem(page, item)
    await page
      .getByRole("button", {
        name: `Send to another team: ${item.title}`,
        exact: true,
      })
      .click()
    const dialog = page.getByRole("dialog", { name: "Send to another team" })
    await dialog.getByRole("combobox", { name: "Department" }).click()
    await page
      .getByRole("option", { name: "Human Resources", exact: true })
      .click()
    await dialog.getByRole("button", { name: "Save" }).click()
    await expect(page.getByText("Sent to Human Resources")).toBeVisible()
    await page.getByRole("combobox", { name: "Department" }).click()
    await page
      .getByRole("option", { name: "Human Resources", exact: true })
      .click()
    await page.getByRole("combobox", { name: "Status" }).click()
    await page.getByRole("option", { name: "Recently moved in" }).click()
    await expect(page.getByText(/Moved from Training/)).toBeVisible()
    await capture(page, "recently-moved-in")
  } finally {
    await restoreItem(item)
  }
})
