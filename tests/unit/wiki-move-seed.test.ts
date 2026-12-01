import { readFileSync } from "node:fs"

import { describe, expect, it } from "vitest"

import { isAllowedWikiMoveUrl, PRODUCTION_PROJECT_REF } from "@/lib/wiki-move"
import {
  compareCounts,
  parseCsv,
  assertSafeTarget,
  parseSeedArgs,
  planSeed,
  resolveTarget,
  selectSeedRows,
  type DeptCountsFile,
  type DirectoryDepartment,
  type ExistingItem,
} from "@/lib/wiki-move-seed"

const DEPARTMENTS: DirectoryDepartment[] = [
  { id: "d-originating", title: "Originating" },
  { id: "d-operations", title: "Operations" },
  { id: "d-it", title: "IT and Logins" },
]

const CSV_HEADER =
  "source,source_key,title,title_on_wiki,url,item_type,old_page,section,folder_path,also_on,department,confidence,basis,candidates,hub_match,note,counted,prev_department,changed"

function csvLine(overrides: Record<string, string>) {
  const row: Record<string, string> = {
    source: "training wiki",
    source_key: "key-1",
    title: "Disaster Recovery plan",
    title_on_wiki: "Disaster Recovery plan",
    url: "https://drive.google.com/file/d/abc/view",
    item_type: "gdrive_file",
    old_page: "Home",
    section: "",
    folder_path: "",
    also_on: "",
    department: "Originating",
    confidence: "low",
    basis: "test",
    candidates: "Operations",
    hub_match: "",
    note: "",
    counted: "yes",
    prev_department: "",
    changed: "",
    ...overrides,
  }
  const keys = CSV_HEADER.split(",")
  return keys
    .map((key) => {
      const value = row[key] ?? ""
      return /[",\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
    })
    .join(",")
}

describe("wiki-move seed selection", () => {
  it("includes counted yes and unreadable folders, and maps sources", () => {
    const csv = [
      CSV_HEADER,
      csvLine({ source_key: "a", counted: "yes" }),
      csvLine({
        source_key: "b",
        counted: "no-access folder (1 decision, size unknown)",
        item_type: "folder",
        url: "https://drive.google.com/drive/folders/b",
      }),
      csvLine({
        source_key: "c",
        counted: "folder not crawled (1 decision, size unknown)",
        item_type: "folder",
        source: "Reverse wiki",
        url: "https://drive.google.com/drive/folders/c",
        department: "Operations",
      }),
      csvLine({
        source_key: "d",
        counted: "no (already in Hub, published)",
      }),
      csvLine({
        source: "Canva marketing",
        source_key: "e",
        url: "https://www.canva.com/design/e",
        counted: "yes",
        department: "Operations",
      }),
    ].join("\n")
    const rows = selectSeedRows(parseCsv(csv))
    expect(
      rows.map((row) => [row.source_key, row.source, row.unreadable])
    ).toEqual([
      ["a", "training_wiki", null],
      ["b", "training_wiki", "no_access"],
      ["c", "reverse_wiki", "not_crawled"],
      ["e", "canva_marketing", null],
    ])
  })

  it("rejects javascript, http, and off-allowlist hosts before any write", () => {
    expect(isAllowedWikiMoveUrl("javascript:alert(1)")).toBe(false)
    expect(
      isAllowedWikiMoveUrl("http://drive.google.com/file/d/abc/view")
    ).toBe(false)
    expect(isAllowedWikiMoveUrl("https://evil.example.com/file")).toBe(false)
    const csv = [
      CSV_HEADER,
      csvLine({ source_key: "js", url: "javascript:alert(1)" }),
    ].join("\n")
    expect(() => selectSeedRows(parseCsv(csv))).toThrow(/allowlist/)
    const http = [
      CSV_HEADER,
      csvLine({
        source_key: "http",
        url: "http://drive.google.com/file/d/abc/view",
      }),
    ].join("\n")
    expect(() => selectSeedRows(parseCsv(http))).toThrow(/allowlist/)
    const evil = [
      CSV_HEADER,
      csvLine({
        source_key: "evil",
        url: "https://evil.example.com/file",
      }),
    ].join("\n")
    expect(() => selectSeedRows(parseCsv(evil))).toThrow(/allowlist/)
  })

  it("fails loudly when a CSV department is missing from the directory", () => {
    const rows = selectSeedRows(
      parseCsv(
        [CSV_HEADER, csvLine({ department: "Not A Real Team" })].join("\n")
      )
    )
    expect(() =>
      planSeed({ rows, existing: [], departments: DEPARTMENTS })
    ).toThrow(/Not A Real Team/)
  })
})

describe("wiki-move re-seed plan", () => {
  it("keeps decisions and manual department changes and flags recheck and missing", () => {
    const rows = selectSeedRows(
      parseCsv(
        [
          CSV_HEADER,
          csvLine({
            source_key: "kept-done",
            title: "New title",
            url: "https://drive.google.com/file/d/kept-done/view",
          }),
          csvLine({
            source_key: "manual-dept",
            department: "IT and Logins",
          }),
        ].join("\n")
      )
    )
    const existing: ExistingItem[] = [
      {
        source_key: "kept-done",
        title: "Old title",
        url: "https://drive.google.com/file/d/old/view",
        department_id: "d-originating",
        department_title_snapshot: "Originating",
        seed_department_id: "d-originating",
        department_source: "seed",
        status: "moved",
        needs_recheck: false,
        missing_from_crawl: false,
      },
      {
        source_key: "manual-dept",
        title: "Disaster Recovery plan",
        url: "https://drive.google.com/file/d/abc/view",
        department_id: "d-operations",
        department_title_snapshot: "Operations",
        seed_department_id: "d-originating",
        department_source: "manual",
        status: "todo",
        needs_recheck: false,
        missing_from_crawl: false,
      },
      {
        source_key: "gone",
        title: "Removed from crawl",
        url: "https://drive.google.com/file/d/gone/view",
        department_id: "d-originating",
        department_title_snapshot: "Originating",
        seed_department_id: "d-originating",
        department_source: "seed",
        status: "not_needed",
        needs_recheck: false,
        missing_from_crawl: false,
      },
    ]
    const plan = planSeed({
      rows,
      existing,
      departments: DEPARTMENTS,
      now: "2026-11-30T00:00:00.000Z",
    })
    expect(plan.inserts).toEqual([])
    expect(plan.recheckKeys).toEqual(["kept-done"])
    expect(plan.missingKeys).toEqual(["gone"])
    const kept = plan.updates.find((row) => row.source_key === "kept-done")
    expect(kept?.title).toBe("New title")
    expect(kept?.needs_recheck).toBe(true)
    expect(kept?.department_id).toBe("d-originating")
    const manual = plan.updates.find((row) => row.source_key === "manual-dept")
    expect(manual?.department_id).toBe("d-operations")
    expect(manual?.department_title_snapshot).toBe("Operations")
    expect(manual?.seed_department_id).toBe("d-it")
    expect(manual).not.toHaveProperty("status")
    expect(manual).not.toHaveProperty("department_source")
  })
})

describe("wiki-move seed CLI target", () => {
  it("requires --env local|staging|prod and guards production", () => {
    expect(() => parseSeedArgs([])).toThrow(/--env local\|staging\|prod/)
    expect(() => parseSeedArgs(["--env", "prod"])).toThrow(/--confirm/)
    expect(() => parseSeedArgs(["--env", "production"])).toThrow(/--env local\|staging\|prod/)
    expect(() => parseSeedArgs(["--env", "dev"])).toThrow(/--env local\|staging\|prod/)
    expect(parseSeedArgs(["--env", "prod", "--confirm"])).toMatchObject({
      env: "prod",
      confirm: true,
      apply: false,
    })
    expect(
      parseSeedArgs(["--env", "prod", "--confirm", "--apply"])
    ).toMatchObject({ env: "prod", confirm: true, apply: true })
    expect(
      resolveTarget("local", {
        NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
        SUPABASE_SERVICE_ROLE_KEY: "local-key",
      }).ref
    ).toBe("local")
    expect(() =>
      resolveTarget("local", {
        NEXT_PUBLIC_SUPABASE_URL: `https://${PRODUCTION_PROJECT_REF}.supabase.co`,
        SUPABASE_SERVICE_ROLE_KEY: "key",
      })
    ).toThrow(/production/)
    expect(() =>
      resolveTarget("staging", {
        CANOPY_STAGING_SUPABASE_URL: `https://${PRODUCTION_PROJECT_REF}.supabase.co`,
        CANOPY_STAGING_SUPABASE_SERVICE_ROLE_KEY: "key",
      })
    ).toThrow(/production/)
    expect(() =>
      resolveTarget("staging", {
        CANOPY_STAGING_SUPABASE_URL: "https://other.supabase.co",
        CANOPY_STAGING_SUPABASE_SERVICE_ROLE_KEY: "key",
      })
    ).toThrow(/expected/)
    expect(() =>
      resolveTarget("prod", {
        CANOPY_PROD_SUPABASE_URL: "https://other.supabase.co",
        CANOPY_PROD_SUPABASE_SERVICE_ROLE_KEY: "key",
      })
    ).toThrow(/canopy-hub-prod/)
    const prod = resolveTarget("prod", {
      CANOPY_PROD_SUPABASE_URL: `https://${PRODUCTION_PROJECT_REF}.supabase.co`,
      CANOPY_PROD_SUPABASE_SERVICE_ROLE_KEY: "key",
    })
    expect(prod.ref).toBe(PRODUCTION_PROJECT_REF)
    expect(() => assertSafeTarget(prod)).not.toThrow()
    expect(() =>
      assertSafeTarget({
        env: "prod",
        url: "https://other.supabase.co",
        key: "key",
        ref: PRODUCTION_PROJECT_REF,
      })
    ).toThrow(/canopy-hub-prod/)
  })
})

describe("wiki-move seed CSV counts", () => {
  it("selects 1,375 counted items plus 10 unreadable folders matching dept_counts_v2.json", () => {
    const csv = readFileSync(
      "scripts/wiki-move-data/item-departments-v2.csv",
      "utf8"
    )
    const expected = JSON.parse(
      readFileSync("scripts/wiki-move-data/dept_counts_v2.json", "utf8")
    ) as DeptCountsFile
    const rows = selectSeedRows(parseCsv(csv))
    expect(rows).toHaveLength(1385)
    expect(rows.filter((row) => row.unreadable)).toHaveLength(10)
    const plan = planSeed({
      rows,
      existing: [],
      departments: Object.keys(expected.by_department)
        .filter((name) => name !== "Unassigned")
        .map((title, index) => ({
          id: `dept-${index}`,
          title,
        })),
    })
    expect(compareCounts(plan, expected)).toEqual([])
    expect(plan.bySource.training_wiki.items).toBe(876)
    expect(plan.bySource.canva_marketing.items).toBe(397)
    expect(plan.bySource.reverse_wiki.items).toBe(102)
  })
})
