import { describe, expect, it } from "vitest"

import { isAllowedWikiMoveUrl } from "@/lib/wiki-move"
import type { WikiNodeRow } from "@/lib/wiki"
import {
  buildWikiMoveCsv,
  escapeCsvCell,
  formatUnreadableProgressNote,
  formatWikiMoveProgress,
  isRecentlyMovedIn,
  latestMoveIn,
  parseWikiMoveFilters,
  resolvePastedHubPage,
  defaultWikiMoveDepartment,
  wikiMoveCsvDocument,
  wikiMoveCsvFilename,
  wikiMoveDepartmentFilterOptions,
  wikiMoveExternalHref,
  wikiMoveItemVisible,
  wikiMoveProgressFor,
  wikiMoveSearchHref,
  wikiMoveTrackerSignature,
  WIKI_MOVE_RECENT_MS,
  type WikiMoveItemView,
  type WikiMoveReassignment,
} from "@/lib/wiki-move-view"

const ORIGIN = "http://127.0.0.1:3000"
const NOW = Date.parse("2026-11-30T18:00:00.000Z")

function item(overrides: Partial<WikiMoveItemView> = {}): WikiMoveItemView {
  return {
    id: "item-1",
    source: "training_wiki",
    title: "Funding checklist",
    url: "https://drive.google.com/file/d/abc/view",
    itemType: "folder file: PDF",
    folderPath: "Canopy Logos / .PNG logos",
    oldPages: ["Home"],
    unreadable: null,
    note: null,
    departmentId: "dept-training",
    departmentTitle: "Training",
    status: "todo",
    hubNodeId: null,
    reason: null,
    decisionNote: null,
    decidedBy: null,
    decidedAt: null,
    version: 1,
    needsRecheck: false,
    missingFromCrawl: false,
    ...overrides,
  }
}

function node(
  id: string,
  shortId: number,
  overrides: Partial<WikiNodeRow> = {}
): WikiNodeRow {
  return {
    id,
    short_id: shortId,
    parent_id: null,
    type: "folder",
    slug: id,
    title: id,
    status: "published",
    sort_order: 0,
    current_revision_id: null,
    created_by: null,
    updated_by: null,
    created_at: "2026-11-30T00:00:00.000Z",
    updated_at: "2026-11-30T00:00:00.000Z",
    ...overrides,
  }
}

const nodes = [
  node("root", 1, { title: "Canopy Wiki" }),
  node("folder", 3, { parent_id: "root", title: "Operations" }),
  node("page", 2, {
    parent_id: "folder",
    type: "page",
    title: "Funding Checklist",
  }),
  node("archived-page", 4, {
    parent_id: "folder",
    type: "page",
    title: "Old page",
    status: "archived",
  }),
  node("archived-folder", 5, {
    parent_id: "root",
    title: "Archived section",
    status: "archived",
  }),
  node("buried", 6, {
    parent_id: "archived-folder",
    type: "page",
    title: "Buried page",
  }),
]

describe("wiki move URL filters", () => {
  const options = {
    departmentIds: ["dept-training", "dept-hr"],
    defaultDepartmentId: "unassigned",
  }

  it("defaults source to all and status to to do", () => {
    expect(parseWikiMoveFilters(new URLSearchParams(), options)).toEqual({
      dept: "unassigned",
      source: "all",
      status: "todo",
      q: "",
    })
  })

  it("keeps a known department, source, status, and search", () => {
    const params = new URLSearchParams(
      "dept=dept-training&source=reverse_wiki&status=recent&q=%20Logo%20"
    )
    expect(parseWikiMoveFilters(params, options)).toEqual({
      dept: "dept-training",
      source: "reverse_wiki",
      status: "recent",
      q: "Logo",
    })
  })

  it("drops unknown filters back to the defaults", () => {
    const params = new URLSearchParams(
      "dept=nope&source=blog&status=later&q=ok"
    )
    expect(parseWikiMoveFilters(params, options)).toMatchObject({
      dept: "unassigned",
      source: "all",
      status: "todo",
      q: "ok",
    })
  })

  it("builds a shareable href and omits default source and status", () => {
    expect(
      wikiMoveSearchHref({
        dept: "dept-hr",
        source: "all",
        status: "todo",
        q: "",
      })
    ).toBe("/wiki/move?dept=dept-hr")
    expect(
      wikiMoveSearchHref({
        dept: "unassigned",
        source: "canva_marketing",
        status: "done",
        q: "flyers",
      })
    ).toBe(
      "/wiki/move?dept=unassigned&source=canva_marketing&status=done&q=flyers"
    )
  })
})

describe("wiki move allowlist", () => {
  it("allows the crawl hosts and rejects everything else", () => {
    const allowed = [
      "https://drive.google.com/file/d/abc/view",
      "https://docs.google.com/document/d/abc/edit",
      "https://sites.google.com/view/training",
      "https://www.youtube.com/watch?v=abc",
      "https://youtu.be/abc",
      "https://forms.gle/abc",
      "https://www.canva.com/design/abc/view",
      "https://canva.link/abc",
      "https://canopymortgage.my.canva.site/flyers",
      "https://www.loom.com/share/abc",
    ]
    for (const url of allowed) {
      expect(isAllowedWikiMoveUrl(url)).toBe(true)
      expect(wikiMoveExternalHref(url)).toBe(url)
    }
    for (const url of [
      "javascript:alert(1)",
      "http://drive.google.com/file/d/abc/view",
      "https://evil.example/file",
      "https://drive.google.com.evil/file",
    ]) {
      expect(isAllowedWikiMoveUrl(url)).toBe(false)
      expect(wikiMoveExternalHref(url)).toBeNull()
    }
  })
})

describe("wiki move progress", () => {
  const rows = [
    item({ id: "moved", status: "moved" }),
    item({ id: "dropped", status: "not_needed", reason: "outdated" }),
    item({ id: "open" }),
    item({ id: "folder", unreadable: "no_access", itemType: "folder" }),
    item({ id: "other-team", departmentId: "dept-hr" }),
    item({ id: "canva", source: "canva_marketing", status: "moved" }),
  ]

  it("counts decided items and leaves unreadable folders out of the total", () => {
    const progress = wikiMoveProgressFor(rows, {
      dept: "dept-training",
      source: "all",
    })
    expect(progress).toEqual({
      total: 4,
      done: 3,
      moved: 2,
      notNeeded: 1,
      unreadable: 1,
    })
    expect(formatWikiMoveProgress(progress)).toBe(
      "3 of 4 items done · 2 moved · 1 not needed"
    )
    expect(formatUnreadableProgressNote(progress.unreadable)).toMatch(
      /1 folder with an unknown size is not included/
    )
    expect(formatUnreadableProgressNote(0)).toBeNull()
  })

  it("respects the source filter", () => {
    expect(
      wikiMoveProgressFor(rows, {
        dept: "dept-training",
        source: "canva_marketing",
      })
    ).toMatchObject({ total: 1, moved: 1, done: 1 })
  })
})

describe("wiki move list rules", () => {
  it("keeps a changed decision in To do and hides plain done rows", () => {
    const open = item()
    const done = item({ id: "done", status: "moved" })
    const changed = item({
      id: "changed",
      status: "moved",
      needsRecheck: true,
    })
    const filters = {
      dept: "dept-training",
      source: "all" as const,
      status: "todo" as const,
      q: "",
    }
    expect(wikiMoveItemVisible(open, filters, null, NOW)).toBe(true)
    expect(wikiMoveItemVisible(done, filters, null, NOW)).toBe(false)
    expect(wikiMoveItemVisible(changed, filters, null, NOW)).toBe(true)
    expect(
      wikiMoveItemVisible(
        item({ id: "gone", status: "moved", missingFromCrawl: true }),
        filters,
        null,
        NOW
      )
    ).toBe(true)
  })

  it("lists departments that have items and pins Unassigned only while it is used", () => {
    const departments = [
      { id: "dept-hr", title: "Human Resources" },
      { id: "dept-training", title: "Training" },
    ]
    const rows = [
      item(),
      item({ id: "open", departmentId: null, departmentTitle: null }),
    ]
    expect(
      wikiMoveDepartmentFilterOptions(rows, departments, "dept-training")
    ).toEqual([
      { id: "unassigned", title: "Unassigned" },
      { id: "dept-training", title: "Training" },
    ])
    expect(
      wikiMoveDepartmentFilterOptions([item()], departments, "dept-hr")
    ).toEqual([
      { id: "dept-hr", title: "Human Resources" },
      { id: "dept-training", title: "Training" },
    ])
    expect(defaultWikiMoveDepartment(rows, departments)).toBe("unassigned")
    expect(defaultWikiMoveDepartment([item()], departments)).toBe(
      "dept-training"
    )
  })

  it("matches a reassignment into this team from the last 7 days", () => {
    const row = item({
      departmentId: "dept-hr",
      departmentTitle: "Human Resources",
    })
    const recent: WikiMoveReassignment = {
      eventId: "e1",
      itemId: row.id,
      fromTitle: "Training",
      toDepartmentId: "dept-hr",
      createdAt: new Date(NOW - 60_000).toISOString(),
    }
    const stale: WikiMoveReassignment = {
      ...recent,
      eventId: "e0",
      createdAt: new Date(NOW - WIKI_MOVE_RECENT_MS - 60_000).toISOString(),
    }
    expect(latestMoveIn([stale, recent], row)?.eventId).toBe("e1")
    expect(isRecentlyMovedIn(recent.createdAt, NOW)).toBe(true)
    expect(isRecentlyMovedIn(stale.createdAt, NOW)).toBe(false)
    expect(
      wikiMoveItemVisible(
        row,
        { dept: "dept-hr", source: "all", status: "recent", q: "" },
        recent,
        NOW
      )
    ).toBe(true)
    expect(
      wikiMoveItemVisible(
        row,
        { dept: "dept-training", source: "all", status: "recent", q: "" },
        recent,
        NOW
      )
    ).toBe(false)
  })
})

describe("wiki move CSV", () => {
  it("prefixes formula triggers and quotes special characters", () => {
    expect(escapeCsvCell("=1+1")).toBe("'=1+1")
    expect(escapeCsvCell("+1")).toBe("'+1")
    expect(escapeCsvCell("-1")).toBe("'-1")
    expect(escapeCsvCell("@cmd")).toBe("'@cmd")
    expect(escapeCsvCell("\tcmd")).toBe("'\tcmd")
    // CR is both a formula trigger and a record separator, so the cell is quoted.
    expect(escapeCsvCell("\rcmd")).toBe('"' + "'\rcmd" + '"')
    expect(escapeCsvCell('say "hi", friend')).toBe('"say ""hi"", friend"')
    expect(escapeCsvCell("=1,2")).toBe(`"'=1,2"`)
    expect(escapeCsvCell(" =1+1")).toBe("' =1+1")
    expect(escapeCsvCell("\n=1+1")).toBe('"\'\n=1+1"')
    expect(escapeCsvCell("Funding checklist")).toBe("Funding checklist")
    const before = item()
    const after = item({ title: "Renamed checklist", needsRecheck: true })
    expect(wikiMoveTrackerSignature([before], [])).not.toBe(
      wikiMoveTrackerSignature([after], [])
    )
    expect(
      buildWikiMoveCsv([
        ["item", "url"],
        ["=1+1", "a,b"],
      ])
    ).toBe('item,url\r\n\'=1+1,"a,b"')
  })

  it("exports the filtered rows with escaped titles", () => {
    const dangerous = item({
      id: "danger",
      title: "=1+1",
      url: "https://drive.google.com/file/d/danger/view",
      status: "not_needed",
      reason: "other",
      decisionNote: "note, with comma",
      decidedBy: "user-1",
      decidedAt: "2026-11-30T18:00:00.000Z",
    })
    const csv = wikiMoveCsvDocument([dangerous], [], {
      departments: [{ id: "dept-training", title: "Training" }],
      names: { "user-1": "Ada" },
      hubPages: {},
    })
    expect(
      csv.startsWith("item,url,department,status,reason,note,Hub page")
    ).toBe(true)
    expect(csv).toContain("'=1+1")
    expect(csv).toContain('"note, with comma"')
    expect(csv).toContain("Other")
    expect(wikiMoveCsvFilename("Third-Party / Specialist", new Date(NOW))).toBe(
      "wiki-move-third-party-specialist-2026-11-30.csv"
    )
  })
})

describe("pasted Hub URLs", () => {
  it("accepts a same-origin wiki page and rejects the rest", () => {
    expect(resolvePastedHubPage("/wiki/1/3/2", ORIGIN, nodes)).toEqual({
      ok: true,
      nodeId: "page",
    })
    expect(
      resolvePastedHubPage(`${ORIGIN}/wiki/1/3/2?revision=1`, ORIGIN, nodes)
    ).toEqual({ ok: true, nodeId: "page" })
    expect(
      resolvePastedHubPage("https://evil.example/wiki/1/3/2", ORIGIN, nodes)
    ).toEqual({
      ok: false,
      error: "Paste a Hub wiki link.",
    })
    expect(resolvePastedHubPage("javascript:alert(1)", ORIGIN, nodes).ok).toBe(
      false
    )
    expect(resolvePastedHubPage("/wiki/tags", ORIGIN, nodes)).toEqual({
      ok: false,
      error: "That Hub page isn't available.",
    })
    expect(resolvePastedHubPage("/wiki/1/3", ORIGIN, nodes)).toEqual({
      ok: false,
      error: "Choose a page, not a folder.",
    })
    expect(resolvePastedHubPage("/wiki/1/3/4", ORIGIN, nodes)).toEqual({
      ok: false,
      error: "That page is archived.",
    })
    expect(resolvePastedHubPage("/wiki/1/5/6", ORIGIN, nodes)).toEqual({
      ok: false,
      error: "That page is archived.",
    })
    expect(resolvePastedHubPage("/wiki/1/99", ORIGIN, nodes)).toEqual({
      ok: false,
      error: "That Hub page isn't available.",
    })
  })
})
