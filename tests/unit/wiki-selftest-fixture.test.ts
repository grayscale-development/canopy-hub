import { describe, expect, it } from "vitest"

import {
  readWikiSelftestFixture,
  wikiSelftestFixtureBytes,
  wikiSelftestFixtureCandidates,
} from "@/lib/wiki-selftest-fixture"

describe("wiki self-test fixture lookup", () => {
  it("searches the process cwd and the module directory", () => {
    const candidates = wikiSelftestFixtureCandidates(
      "/var/task",
      "/var/task/app/api/wiki/extract/selftest"
    )
    expect(candidates).toContain(
      "/var/task/tests/fixtures/wiki-samples/it-password-reset-doc.pdf"
    )
    expect(candidates).toContain(
      "/var/task/app/api/wiki/extract/selftest/tests/fixtures/wiki-samples/it-password-reset-doc.pdf"
    )
    expect(candidates[0]).toBe(
      "/var/task/tests/fixtures/wiki-samples/it-password-reset-doc.pdf"
    )
  })

  it("reads the first candidate that exists", async () => {
    const seen: string[] = []
    const bytes = await readWikiSelftestFixture({
      candidates: ["/missing/a.pdf", "/found/b.pdf"],
      exists: (candidate) => candidate.endsWith("b.pdf"),
      read: async (candidate) => {
        seen.push(candidate)
        return Buffer.from("from-disk")
      },
    })
    expect(seen).toEqual(["/found/b.pdf"])
    expect(bytes.toString()).toBe("from-disk")
  })

  it("falls back to the embedded password-reset PDF", async () => {
    const bytes = await readWikiSelftestFixture({
      candidates: ["/missing/a.pdf"],
      exists: () => false,
    })
    expect(bytes.subarray(0, 4).toString()).toBe("%PDF")
    expect(bytes.equals(wikiSelftestFixtureBytes())).toBe(true)
  })
})
