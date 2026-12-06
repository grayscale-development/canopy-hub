import { describe, expect, it } from "vitest"

import {
  isLocalHelpDeskUrl,
  resetHelpDeskFixtures,
  seedHelpDeskFixtures,
} from "../setup/help-desk-fixtures"

describe("Help Desk fixture target guard", () => {
  it("accepts only the local Supabase API URL for routine seeding", async () => {
    expect(isLocalHelpDeskUrl("http://127.0.0.1:54321")).toBe(true)
    expect(isLocalHelpDeskUrl("http://localhost:54321")).toBe(true)
    expect(isLocalHelpDeskUrl("https://example.invalid")).toBe(false)
    await expect(
      seedHelpDeskFixtures("https://example.invalid", "")
    ).rejects.toThrow("local Supabase")
  })

  it("refuses a remote reset without the explicit staging opt-in", async () => {
    await expect(
      resetHelpDeskFixtures("https://example.invalid", "")
    ).rejects.toThrow("local Supabase")
  })
})
