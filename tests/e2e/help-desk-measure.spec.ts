import { expect, test } from "@playwright/test"
import { signInHelpDesk } from "./help-desk-helpers"

test.skip(process.env.HELP_DESK_MEASURE !== "1", "Run measurements explicitly")
test("measure local Help Desk", async ({ page }) => {
  test.setTimeout(240_000)
  await signInHelpDesk(page)
  const samples: Record<string, number[]> = {
    list: [],
    ticket: [],
    suggestion: [],
  }
  for (let i = 0; i < 20; i++) {
    for (const [name, path] of [
      ["list", "/help-desk"],
      ["ticket", "/help-desk/1001"],
    ] as const) {
      const start = performance.now()
      await page.goto(path)
      const server = await page.evaluate(() => {
        const nav = performance.getEntriesByType(
          "navigation"
        )[0] as PerformanceNavigationTiming
        return nav.responseStart - nav.startTime
      })
      samples[name].push(server)
      if (name === "ticket") {
        await expect(
          page.getByRole("button", { name: "Edit", exact: true })
        ).toBeVisible()
        samples.suggestion.push(performance.now() - start)
      }
    }
  }
  for (const [name, values] of Object.entries(samples)) {
    values.sort((a, b) => a - b)
    console.log(
      `${name}: n=${values.length} p50=${values[9].toFixed(1)}ms p95=${values[18].toFixed(1)}ms`
    )
  }
})
