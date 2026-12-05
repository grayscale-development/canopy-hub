import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

describe("canopy production refresh hook", () => {
  it("runs after a successful production_data sync and stays beside the department refresh", () => {
    const source = readFileSync("supabase/functions/data-sync/index.ts", "utf8")
    const success = source.indexOf('} else if (status === "success") {')
    const nextGate = source.indexOf("if (!shouldContinue)", success)
    expect(success).toBeGreaterThanOrEqual(0)
    expect(nextGate).toBeGreaterThan(success)
    const branch = source.slice(success, nextGate)
    expect(branch).toContain(
      "shouldRefreshCanopyProduction(source.source_key, status)"
    )
    expect(branch).toContain("refreshCanopyProductionMonthly(")
    expect(branch).toContain(
      "refreshDepartmentSnapshots(source.source_key, runId)"
    )
    expect(branch).toContain('rpc("refresh_canopy_production_monthly")')
  })
})
