import { describe, expect, it } from "vitest"

import { isAllowedWikiMoveUrl } from "@/lib/wiki-move"
import type { WikiNodeRow } from "@/lib/wiki"
import {
  formatWikiMoveProgress,
  isRecentlyMovedIn,
  latestMoveIn,
  parseWikiMoveFilters,
  readWikiMoveFilterPicks,
  resolvePastedHubPage,
  resolveWikiMoveFilters,
  defaultWikiMoveDepartment,
  usableWikiMoveDepartment,
  wikiMoveDepartmentFilterOptions,
  wikiMoveExternalHref,
  wikiMoveFilterStorageKey,
  wikiMoveItemVisible,
  wikiMoveProgressFor,
  wikiMoveSearchHref,
  wikiMoveTrackerSignature,
  WIKI_MOVE_ALL_DEPARTMENTS,
  WIKI_MOVE_RECENT_MS,
  WIKI_MOVE_UNASSIGNED,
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
  }

  it("defaults department and status to all", () => {
    expect(parseWikiMoveFilters(new URLSearchParams(), options)).toEqual({
      dept: WIKI_MOVE_ALL_DEPARTMENTS,
      status: "all",
      q: "",
    })
  })

  it("keeps a known department, status, and search, and ignores source", () => {
    const params = new URLSearchParams(
      "dept=dept-training&source=reverse_wiki&status=recent&q=%20Logo%20"
    )
    expect(parseWikiMoveFilters(params, options)).toEqual({
      dept: "dept-training",
      status: "recent",
      q: "Logo",
    })
  })

  it("drops unknown filters back to the defaults", () => {
    const params = new URLSearchParams(
      "dept=nope&source=blog&status=later&q=ok"
    )
    expect(parseWikiMoveFilters(params, options)).toMatchObject({
      dept: WIKI_MOVE_ALL_DEPARTMENTS,
      status: "all",
      q: "ok",
    })
  })

  it("keeps dept=all in the URL and omits the default all status", () => {
    expect(
      parseWikiMoveFilters(new URLSearchParams("dept=all"), options)
    ).toMatchObject({ dept: WIKI_MOVE_ALL_DEPARTMENTS, status: "all" })
    expect(
      wikiMoveSearchHref({
        dept: WIKI_MOVE_ALL_DEPARTMENTS,
        status: "all",
        q: "",
      })
    ).toBe("/wiki/move?dept=all")
    expect(
      wikiMoveSearchHref({
        dept: WIKI_MOVE_ALL_DEPARTMENTS,
        status: "todo",
        q: "",
      })
    ).toBe("/wiki/move?dept=all&status=todo")
  })

  it("builds a shareable href, omits default status, and never writes source", () => {
    expect(
      wikiMoveSearchHref({
        dept: "dept-hr",
        status: "all",
        q: "",
      })
    ).toBe("/wiki/move?dept=dept-hr")
    expect(
      wikiMoveSearchHref({
        dept: "dept-hr",
        status: "todo",
        q: "",
      })
    ).toBe("/wiki/move?dept=dept-hr&status=todo")
    expect(
      wikiMoveSearchHref({
        dept: "unassigned",
        status: "done",
        q: "flyers",
      })
    ).toBe("/wiki/move?dept=unassigned&status=done&q=flyers")
  })
})

describe("wiki move saved filter picks", () => {
  const options = {
    departmentIds: ["dept-training", "dept-hr"],
    occupiedDepartmentIds: ["dept-training", "dept-hr", null],
  }

  it("keys storage per user and skips a missing user id", () => {
    expect(wikiMoveFilterStorageKey("user-1")).toBe("wiki-move-filters:user-1")
    expect(wikiMoveFilterStorageKey("")).toBeNull()
    expect(wikiMoveFilterStorageKey("   ")).toBeNull()
  })

  it("reads valid picks and rejects bad payloads", () => {
    expect(
      readWikiMoveFilterPicks(
        JSON.stringify({ dept: "unassigned", status: "todo" })
      )
    ).toEqual({ dept: "unassigned", status: "todo" })
    expect(readWikiMoveFilterPicks(null)).toBeNull()
    expect(readWikiMoveFilterPicks("{")).toBeNull()
    expect(
      readWikiMoveFilterPicks(JSON.stringify({ dept: "", status: "todo" }))
    ).toBeNull()
    expect(
      readWikiMoveFilterPicks(
        JSON.stringify({ dept: "unassigned", status: "later" })
      )
    ).toBeNull()
  })

  it("falls back to All when a department is gone or empty", () => {
    expect(
      usableWikiMoveDepartment("dept-gone", options)
    ).toBe(WIKI_MOVE_ALL_DEPARTMENTS)
    expect(
      usableWikiMoveDepartment("dept-training", {
        departmentIds: ["dept-training"],
        occupiedDepartmentIds: ["dept-hr"],
      })
    ).toBe(WIKI_MOVE_ALL_DEPARTMENTS)
    expect(
      usableWikiMoveDepartment(WIKI_MOVE_UNASSIGNED, {
        departmentIds: ["dept-hr"],
        occupiedDepartmentIds: ["dept-hr"],
      })
    ).toBe(WIKI_MOVE_ALL_DEPARTMENTS)
    expect(usableWikiMoveDepartment("dept-hr", options)).toBe("dept-hr")
    expect(usableWikiMoveDepartment(WIKI_MOVE_UNASSIGNED, options)).toBe(
      WIKI_MOVE_UNASSIGNED
    )
  })

  it("lets an explicit URL param win over saved picks", () => {
    const saved = { dept: "dept-hr", status: "done" as const }
    expect(
      resolveWikiMoveFilters(new URLSearchParams("dept=dept-training&status=todo"), {
        ...options,
        saved,
      })
    ).toEqual({ dept: "dept-training", status: "todo", q: "" })
    expect(
      resolveWikiMoveFilters(new URLSearchParams("dept=dept-training"), {
        ...options,
        saved,
      })
    ).toEqual({ dept: "dept-training", status: "done", q: "" })
    expect(
      resolveWikiMoveFilters(new URLSearchParams(), {
        ...options,
        saved,
      })
    ).toEqual({ dept: "dept-hr", status: "done", q: "" })
    expect(
      resolveWikiMoveFilters(new URLSearchParams(), {
        ...options,
        saved: { dept: "dept-gone", status: "todo" },
      })
    ).toEqual({ dept: WIKI_MOVE_ALL_DEPARTMENTS, status: "todo", q: "" })
    expect(resolveWikiMoveFilters(new URLSearchParams(), options)).toEqual({
      dept: WIKI_MOVE_ALL_DEPARTMENTS,
      status: "all",
      q: "",
    })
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
    })
    expect(progress).toEqual({
      total: 4,
      done: 3,
      moved: 2,
      notNeeded: 1,
      unreadable: 1,
    })
    expect(formatWikiMoveProgress(progress)).toBe(
      "3 of 4 items done · 2 transferred · 1 not needed"
    )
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
      { id: "all", title: "All departments" },
      { id: "unassigned", title: "Unassigned" },
      { id: "dept-training", title: "Training" },
    ])
    expect(
      wikiMoveDepartmentFilterOptions([item()], departments, "dept-hr")
    ).toEqual([
      { id: "all", title: "All departments" },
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
        { dept: "dept-hr", status: "recent", q: "" },
        recent,
        NOW
      )
    ).toBe(true)
    expect(
      wikiMoveItemVisible(
        row,
        { dept: "dept-training", status: "recent", q: "" },
        recent,
        NOW
      )
    ).toBe(false)
  })
})

  it("shows every department in All and keeps a sent item visible", () => {
    const training = item()
    const unassigned = item({
      id: "open",
      departmentId: null,
      departmentTitle: null,
    })
    const hr = item({
      id: "hr",
      departmentId: "dept-hr",
      departmentTitle: "Human Resources",
    })
    const filters = {
      dept: WIKI_MOVE_ALL_DEPARTMENTS,
      status: "todo" as const,
      q: "",
    }
    expect(wikiMoveItemVisible(training, filters, null, NOW)).toBe(true)
    expect(wikiMoveItemVisible(unassigned, filters, null, NOW)).toBe(true)
    expect(wikiMoveItemVisible(hr, filters, null, NOW)).toBe(true)
    const sent = { ...training, departmentId: "dept-hr", departmentTitle: "Human Resources" }
    expect(wikiMoveItemVisible(sent, filters, null, NOW)).toBe(true)
    expect(
      wikiMoveProgressFor([training, unassigned, hr, item({ id: "done", status: "moved" })], {
        dept: WIKI_MOVE_ALL_DEPARTMENTS,
      })
    ).toEqual({ total: 4, done: 1, moved: 1, notNeeded: 0, unreadable: 0 })
  })

  it("changes the tracker signature when a title or flag changes", () => {
    const before = item()
    const after = item({ title: "Renamed checklist", needsRecheck: true })
    expect(wikiMoveTrackerSignature([before], [])).not.toBe(
      wikiMoveTrackerSignature([after], [])
    )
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
