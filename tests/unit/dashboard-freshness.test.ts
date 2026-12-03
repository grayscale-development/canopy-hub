import { describe, expect, it } from "vitest"

import {
  delayedReportNotice,
  formatUpdatedAt,
  isSlowDuration,
  nextBusinessDay,
  snapshotFreshness,
} from "@/lib/dashboard-freshness"
import { departmentSnapshotKey } from "@/lib/department-dashboard"

describe("department dashboard freshness", () => {
  it("treats Monday through Friday as business days and skips the weekend", () => {
    expect(nextBusinessDay("2026-12-03")).toBe("2026-12-04")
    expect(nextBusinessDay("2026-12-04")).toBe("2026-12-07")
    expect(nextBusinessDay("2026-12-05")).toBe("2026-12-07")
    expect(nextBusinessDay("2026-12-06")).toBe("2026-12-07")
    expect(nextBusinessDay("2026-12-07")).toBe("2026-12-08")
  })

  it("keeps Friday's snapshot fresh through Monday and delayed on Tuesday", () => {
    const friday = new Date("2026-12-04T18:00:00.000Z")
    const mondayEvening = new Date("2026-12-08T06:30:00.000Z")
    const tuesdayMorning = new Date("2026-12-08T15:00:00.000Z")
    expect(snapshotFreshness(friday, mondayEvening)).toBe("fresh")
    expect(snapshotFreshness(friday, tuesdayMorning)).toBe("delayed")
  })

  it("does not extend a Thursday snapshot across the weekend", () => {
    const thursday = new Date("2026-12-03T18:00:00.000Z")
    const friday = new Date("2026-12-04T18:00:00.000Z")
    const saturday = new Date("2026-12-05T18:00:00.000Z")
    expect(snapshotFreshness(thursday, friday)).toBe("fresh")
    expect(snapshotFreshness(thursday, saturday)).toBe("delayed")
  })

  it("keeps a Saturday snapshot fresh through Monday", () => {
    const saturday = new Date("2026-12-05T18:00:00.000Z")
    const monday = new Date("2026-12-07T18:00:00.000Z")
    const tuesday = new Date("2026-12-08T18:00:00.000Z")
    expect(snapshotFreshness(saturday, monday)).toBe("fresh")
    expect(snapshotFreshness(saturday, tuesday)).toBe("delayed")
  })

  it("treats a far-future computed time as delayed and a few minutes of skew as fresh", () => {
    const now = new Date("2026-12-03T18:00:00.000Z")
    expect(
      snapshotFreshness(new Date("2026-12-03T18:10:00.000Z"), now)
    ).toBe("fresh")
    expect(
      snapshotFreshness(new Date("2026-12-10T18:00:00.000Z"), now)
    ).toBe("delayed")
    expect(snapshotFreshness(new Date("not a date"), now)).toBe("delayed")
  })

  it("formats the Phoenix timestamp and the delayed notice", () => {
    const computedAt = new Date("2026-12-04T15:30:00.000Z")
    expect(formatUpdatedAt(computedAt)).toContain("America/Phoenix")
    expect(formatUpdatedAt(computedAt)).toContain("Dec 4, 2026")
    expect(delayedReportNotice(computedAt)).toBe(
      "This report is delayed. Updated Dec 4, 2026, 8:30 AM America/Phoenix."
    )
  })

  it("alerts only when a read is slower than 3 seconds", () => {
    expect(isSlowDuration(3000)).toBe(false)
    expect(isSlowDuration(3001)).toBe(true)
  })

  it("allows one snapshot dimension and rejects a combination", () => {
    expect(
      departmentSnapshotKey({
        branchId: "B1",
        orgId: null,
        eventMonth: null,
        eventWeek: "2026-12-01",
        eventName: "Funded",
        page: 2,
      })
    ).toEqual({
      supported: true,
      branchId: "B1",
      orgId: "",
      eventMonth: null,
    })
    expect(
      departmentSnapshotKey({
        branchId: "B1",
        orgId: "PA1",
        eventMonth: null,
        eventWeek: null,
        eventName: null,
        page: 1,
      }).supported
    ).toBe(false)
  })
})
