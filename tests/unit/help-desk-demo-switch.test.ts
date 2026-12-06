import { describe, expect, it } from "vitest"
import { demoSwitchTarget } from "@/lib/help-desk-demo-switch"

describe("Help Desk demo switch", () => {
  const local = "http://127.0.0.1:54321"
  it("only switches between the seeded users on local Supabase", () => {
    expect(
      demoSwitchTarget("andrew.bird@canopy.test", true, false, local)?.other
    ).toBe("theo.nash@canopy.test")
    expect(
      demoSwitchTarget("theo.nash@canopy.test", true, false, local)?.other
    ).toBe("andrew.bird@canopy.test")
    expect(demoSwitchTarget("other@canopy.test", true, false, local)).toBeNull()
    expect(
      demoSwitchTarget("andrew.bird@canopy.test", false, false, local)
    ).toBeNull()
    expect(
      demoSwitchTarget("andrew.bird@canopy.test", true, true, local)
    ).toBeNull()
    expect(
      demoSwitchTarget(
        "andrew.bird@canopy.test",
        true,
        false,
        "https://example.test"
      )
    ).toBeNull()
  })
})
