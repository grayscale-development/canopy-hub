import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

describe("canopy production refresh hook", () => {
  const source = readFileSync("supabase/functions/data-sync/index.ts", "utf8")
  const helper = readFileSync(
    "supabase/functions/_shared/canopy-production-refresh.ts",
    "utf8"
  )

  it("gates canopy refresh outside DASHBOARD_SNAPSHOT_SOURCES and before the handoff", () => {
    const gate = source.indexOf("syncRefreshTasks(")
    const handoff = source.indexOf("handoffIfTerminal({", gate)
    expect(gate).toBeGreaterThanOrEqual(0)
    expect(handoff).toBeGreaterThan(gate)
    const block = source.slice(gate, handoff)
    expect(block).toContain("refreshCanopyProductionMonthly(")
    expect(block).toContain('rpc("refresh_canopy_production_monthly")')
    expect(block).toContain("refreshDepartmentSnapshots(source.source_key, runId)")
    expect(block).not.toContain("DASHBOARD_SNAPSHOT_SOURCES.has")
    expect(block).not.toContain("shouldRefreshCanopyProduction(")

    const afterHandoff = source.slice(handoff)
    const employee = afterHandoff.indexOf("refreshEmployeeLatestContextAfterSync(")
    expect(employee).toBeGreaterThanOrEqual(0)
    expect(afterHandoff.indexOf("refreshCanopyProductionMonthly(")).toBe(-1)
    expect(afterHandoff.indexOf("handoffIfTerminal({")).toBeLessThan(employee)
  })

  it("retries the canopy rpc on the original PostgREST error", () => {
    expect(helper).toContain("retryOnceOnTimeout(")
    expect(helper).toContain("isStatementTimeout(result.error)")
    const retry = helper.indexOf("retryOnceOnTimeout(")
    const call = helper.indexOf("input.rpc", retry)
    expect(call).toBeGreaterThan(retry)
  })
})
