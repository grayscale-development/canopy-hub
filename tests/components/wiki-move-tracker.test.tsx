// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))

import { WikiMoveTracker } from "@/components/wiki/wiki-move-tracker"
import type { WikiNodeRow } from "@/lib/wiki"
import type { WikiMoveItemView } from "@/lib/wiki-move-view"

afterEach(cleanup)

function node(
  id: string,
  shortId: number,
  overrides: Partial<WikiNodeRow> = {}
): WikiNodeRow {
  return {
    id,
    short_id: shortId,
    parent_id: shortId === 1 ? null : "root",
    type: shortId === 2 ? "page" : "folder",
    slug: id,
    title: shortId === 2 ? "Funding Checklist" : "Canopy Wiki",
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

function row(overrides: Partial<WikiMoveItemView> = {}): WikiMoveItemView {
  return {
    id: "item-1",
    source: "training_wiki",
    title: "Funding checklist",
    url: "https://drive.google.com/file/d/abc/view",
    itemType: "folder file: PDF",
    folderPath: "Canopy Logos / .PNG logos",
    oldPages: ["Home"],
    unreadable: null,
    note: "Separate Canva site page; insides not crawled — counted as 1 item",
    departmentId: null,
    departmentTitle: null,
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

function renderTracker(items: WikiMoveItemView[]) {
  return render(
    <WikiMoveTracker
      initialFilters={{
        dept: "unassigned",
        source: "all",
        status: "todo",
        q: "",
      }}
      initialItems={items}
      initialEvents={[]}
      departments={[{ id: "dept-hr", title: "Human Resources", sortOrder: 1 }]}
      names={{ "user-1": "Ada" }}
      nodes={[
        node("root", 1),
        node("page", 2, { parent_id: "folder" }),
        node("folder", 3, { parent_id: "root", title: "Operations" }),
      ]}
      archivedNodes={[]}
      signature="1"
      currentUserId="user-1"
      departmentIds={["dept-hr"]}
      defaultDepartmentId="unassigned"
    />
  )
}

describe("wiki move tracker", () => {
  it("renders titles as text and only links allowlisted URLs", () => {
    renderTracker([
      row(),
      row({
        id: "bad",
        title: "<img src=x onerror=alert(1)>",
        url: "javascript:alert(1)",
        folderPath: "Elsewhere",
        note: null,
      }),
    ])

    const safe = screen.getByRole("link", { name: /Funding checklist/ })
    expect(safe).toHaveAttribute(
      "href",
      "https://drive.google.com/file/d/abc/view"
    )
    expect(safe).toHaveAttribute("target", "_blank")
    expect(safe).toHaveAttribute("rel", "noopener noreferrer")
    expect(safe).toHaveTextContent("Funding checklist")
    expect(
      screen.getByText("PDF · Canopy Logos / .PNG logos")
    ).toBeInTheDocument()
    expect(
      screen.getByText("0 of 2 items done · 0 moved · 0 not needed")
    ).toBeInTheDocument()

    const unsafe = screen.getByText("<img src=x onerror=alert(1)>")
    expect(unsafe.closest("a")).toBeNull()
    expect(unsafe.tagName).not.toBe("IMG")
    expect(screen.getByText("Link unavailable")).toBeInTheDocument()
    expect(document.body.querySelector("img")).toBeNull()
  })

  it("opens Not needed without acting, and Other requires a note", async () => {
    const user = userEvent.setup()
    renderTracker([row({ title: "Disaster Recovery plan" })])

    await user.click(
      screen.getByRole("button", { name: "Not needed: Disaster Recovery plan" })
    )
    const dialog = screen.getByRole("dialog", { name: "Not needed" })
    expect(dialog).toBeVisible()
    const save = screen.getByRole("button", { name: "Save" })
    expect(save).toBeDisabled()

    await user.click(
      screen.getByRole("radio", { name: "Other (note required)" })
    )
    expect(save).toBeDisabled()
    await user.type(screen.getByLabelText("Note"), "No longer used")
    expect(save).toBeEnabled()
  })

  it("lets Mark moved save with no Hub page", async () => {
    const user = userEvent.setup()
    renderTracker([row()])
    await user.click(
      screen.getByRole("button", { name: "Mark moved: Funding checklist" })
    )
    expect(screen.getByRole("dialog", { name: "Mark moved" })).toBeVisible()
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled()
  })

  it("shows a done row outcome and Change", () => {
    renderTracker([
      row({
        status: "not_needed",
        reason: "other",
        decisionNote: "Duplicate of the new page",
        decidedBy: "user-1",
        decidedAt: "2026-11-30T18:00:00.000Z",
        needsRecheck: true,
      }),
    ])
    expect(
      screen.getByText(/Duplicate of another item|Other/)
    ).toBeInTheDocument()
    expect(screen.getByText(/Duplicate of the new page/)).toBeInTheDocument()
    expect(screen.getByText("Changed since decided")).toBeInTheDocument()
    expect(
      screen.getByRole("button", { name: "Change: Funding checklist" })
    ).toBeVisible()
    expect(screen.queryByRole("button", { name: /Not needed:/ })).toBeNull()
  })

  it("shows a deleted department and a file missing from the crawl", () => {
    renderTracker([
      row({
        id: "deleted-dept",
        title: "Old marketing flyer",
        departmentTitle: "Marketing",
        missingFromCrawl: true,
      }),
    ])
    expect(screen.getByText("Unassigned (was Marketing)")).toBeInTheDocument()
    expect(
      screen.getByText("Missing from the latest crawl")
    ).toBeInTheDocument()
    expect(
      screen.getByRole("button", {
        name: "Send to another team: Old marketing flyer",
      })
    ).toBeVisible()
  })
})
