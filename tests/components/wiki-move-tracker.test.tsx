// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { toast } from "sonner"

const supabaseState = vi.hoisted(() => ({
  settled: false,
  error: null as { message: string } | null,
  undoError: null as { message: string } | null,
  release: () => undefined as void,
}))

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(() => "toast-1"),
    error: vi.fn(() => "toast-1"),
    dismiss: vi.fn(),
  },
}))

vi.mock("@/lib/supabase/client", () => ({
  createSupabaseBrowserClient: () => ({
    rpc: (name: string) =>
      new Promise((resolve) => {
        supabaseState.release = () => {
          supabaseState.settled = true
          if (name === "wiki_move_undo") {
            resolve(
              supabaseState.undoError
                ? { data: null, error: supabaseState.undoError }
                : { data: 1, error: null }
            )
            return
          }
          resolve(
            supabaseState.error
              ? { data: null, error: supabaseState.error }
              : { data: 2, error: null }
          )
        }
      }),
    from: () => {
      const builder: Record<string, unknown> = {}
      const self = () => builder
      for (const method of ["select", "eq", "order", "limit", "is"]) {
        builder[method] = self
      }
      builder.maybeSingle = async () => ({
        data: { id: "event-1" },
        error: null,
      })
      return builder
    },
  }),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
}))

import { WikiMoveTracker } from "@/components/wiki/wiki-move-tracker"
import type { WikiNodeRow } from "@/lib/wiki"
import type { WikiMoveItemView } from "@/lib/wiki-move-view"

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.releasePointerCapture = () => undefined
  Element.prototype.scrollIntoView = () => undefined
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
  window.history.replaceState(null, "", "/")
  supabaseState.settled = false
  supabaseState.error = null
  supabaseState.undoError = null
  supabaseState.release = () => undefined
  vi.clearAllMocks()
})

function clickUndo() {
  const options = vi.mocked(toast.success).mock.calls[0]?.[1]
  const action = options?.action
  if (
    !action ||
    typeof action !== "object" ||
    !("onClick" in action) ||
    typeof action.onClick !== "function"
  ) {
    throw new Error("Undo action missing")
  }
  act(() => {
    action.onClick({} as never)
  })
  return vi.mocked(toast.success).mock.results[0]?.value
}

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
      screen.getByText("0 of 2 items done · 0 transferred · 0 not needed")
    ).toBeInTheDocument()

    const unsafe = screen.getByText("<img src=x onerror=alert(1)>")
    expect(unsafe.closest("a")).toBeNull()
    expect(unsafe.tagName).not.toBe("IMG")
    expect(screen.getByText("Link unavailable")).toBeInTheDocument()
    expect(document.body.querySelector("img")).toBeNull()

    expect(screen.queryByRole("progressbar")).toBeNull()
    expect(
      screen.queryByText(/unknown size is not included/)
    ).not.toBeInTheDocument()
    expect(screen.getByRole("combobox", { name: "Department" })).toHaveClass(
      "text-left"
    )
    expect(screen.queryByRole("combobox", { name: "Source" })).toBeNull()
    expect(screen.queryByRole("button", { name: "Export CSV" })).toBeNull()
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

  it("lets Transferred to Hub save with no Hub page", async () => {
    const user = userEvent.setup()
    renderTracker([row()])
    await user.click(
      screen.getByRole("button", { name: "Transferred to Hub: Funding checklist" })
    )
    expect(screen.getByRole("dialog", { name: "Transferred to Hub" })).toBeVisible()
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled()
  })

  it("updates the row and shows Undo before the save returns", async () => {
    const user = userEvent.setup()
    renderTracker([row()])
    await user.click(
      screen.getByRole("button", { name: "Transferred to Hub: Funding checklist" })
    )
    await user.click(screen.getByRole("button", { name: "Save" }))

    expect(
      screen.queryByRole("button", { name: "Transferred to Hub: Funding checklist" })
    ).toBeNull()
    expect(
      screen.getByText("1 of 1 items done · 1 transferred · 0 not needed")
    ).toBeInTheDocument()
    expect(toast.success).toHaveBeenCalledWith(
      "Transferred to Hub",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Undo" }),
      })
    )
    expect(supabaseState.settled).toBe(false)
    supabaseState.release()
    await waitFor(() => expect(supabaseState.settled).toBe(true))
  })

  it("updates the same toast in place when Undo is clicked", async () => {
    const user = userEvent.setup()
    renderTracker([row()])
    await user.click(
      screen.getByRole("button", { name: "Transferred to Hub: Funding checklist" })
    )
    await user.click(screen.getByRole("button", { name: "Save" }))

    const toastId = clickUndo()
    expect(toast.dismiss).not.toHaveBeenCalled()
    expect(toast.success).toHaveBeenLastCalledWith(
      "Undone",
      expect.objectContaining({ id: toastId })
    )
    expect(
      vi.mocked(toast.success).mock.calls.at(-1)?.[1]?.action
    ).toBeUndefined()
    expect(
      screen.getByRole("button", { name: "Transferred to Hub: Funding checklist" })
    ).toBeVisible()
    expect(supabaseState.settled).toBe(false)
  })

  it("puts the row back when the undo RPC fails", async () => {
    const user = userEvent.setup()
    renderTracker([row()])
    await user.click(
      screen.getByRole("button", { name: "Transferred to Hub: Funding checklist" })
    )
    await user.click(screen.getByRole("button", { name: "Save" }))
    const toastId = clickUndo()
    const decideRelease = supabaseState.release
    supabaseState.undoError = { message: "nope" }
    decideRelease()
    await waitFor(() => expect(supabaseState.release).not.toBe(decideRelease))
    supabaseState.release()

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not save that change. Refresh and try again."
    )
    expect(
      screen.queryByRole("button", { name: "Transferred to Hub: Funding checklist" })
    ).toBeNull()
    expect(toast.dismiss).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(
      "Could not save that change. Refresh and try again.",
      expect.objectContaining({ id: toastId, action: undefined })
    )
  })

  it("restores the row when the save fails", async () => {
    const user = userEvent.setup()
    supabaseState.error = { message: "nope" }
    renderTracker([row()])
    await user.click(
      screen.getByRole("button", { name: "Transferred to Hub: Funding checklist" })
    )
    await user.click(screen.getByRole("button", { name: "Save" }))
    expect(
      screen.queryByRole("button", { name: "Transferred to Hub: Funding checklist" })
    ).toBeNull()
    supabaseState.release()
    expect(
      await screen.findByRole("button", {
        name: "Transferred to Hub: Funding checklist",
      })
    ).toBeVisible()
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not save that change. Refresh and try again."
    )
    expect(
      screen.getByText("0 of 1 items done · 0 transferred · 0 not needed")
    ).toBeInTheDocument()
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

  it("shows one short tooltip at a time and has no native title", async () => {
    const user = userEvent.setup()
    renderTracker([row()])
    const mark = screen.getByRole("button", {
      name: "Transferred to Hub: Funding checklist",
    })
    const drop = screen.getByRole("button", {
      name: "Not needed: Funding checklist",
    })
    const send = screen.getByRole("button", {
      name: "Send to another team: Funding checklist",
    })
    for (const button of [mark, drop, send]) {
      expect(button).not.toHaveAttribute("title")
    }

    await user.hover(mark)
    expect(await screen.findByRole("tooltip")).toHaveTextContent(/^Transferred to Hub$/)
    expect(screen.getAllByRole("tooltip")).toHaveLength(1)

    await user.hover(drop)
    await waitFor(() => {
      expect(screen.getByRole("tooltip")).toHaveTextContent(/^Not needed$/)
    })
    expect(screen.getAllByRole("tooltip")).toHaveLength(1)

    await user.hover(send)
    await waitFor(() => {
      expect(screen.getByRole("tooltip")).toHaveTextContent(
        /^Send to another team$/
      )
    })
    expect(screen.getAllByRole("tooltip")).toHaveLength(1)

    await user.unhover(send)
    await waitFor(() => {
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument()
    })
  })


  it("lists All departments and keeps items from every team", () => {
    render(
      <WikiMoveTracker
        initialFilters={{ dept: "all", status: "todo", q: "" }}
        initialItems={[
          row(),
          row({
            id: "hr",
            title: "HR policy",
            departmentId: "dept-hr",
            departmentTitle: "Human Resources",
            note: null,
          }),
        ]}
        initialEvents={[]}
        departments={[{ id: "dept-hr", title: "Human Resources", sortOrder: 1 }]}
        names={{ "user-1": "Ada" }}
        nodes={[]}
        archivedNodes={[]}
        signature="all-depts"
        currentUserId="user-1"
        departmentIds={["dept-hr"]}
        defaultDepartmentId="unassigned"
        occupiedDepartmentIds={["dept-hr", null]}
      />
    )
    expect(screen.getByRole("combobox", { name: "Department" })).toHaveTextContent(
      "All departments"
    )
    expect(screen.getByText("Funding checklist")).toBeInTheDocument()
    expect(screen.getByText("HR policy")).toBeInTheDocument()
    expect(
      screen.getByText("0 of 2 items done · 0 transferred · 0 not needed")
    ).toBeInTheDocument()
  })

  it("puts All first in the Status filter", async () => {
    const user = userEvent.setup()
    renderTracker([row()])
    await user.click(screen.getByRole("combobox", { name: "Status" }))
    const options = screen.getAllByRole("option")
    expect(options[0]).toHaveTextContent("All")
  })

  it("restores department and status picks from localStorage", () => {
    window.localStorage.setItem(
      "wiki-move-filters:user-1",
      JSON.stringify({ dept: "all", status: "done" })
    )
    renderTracker([row()])
    expect(
      screen.getByRole("combobox", { name: "Department" })
    ).toHaveTextContent("All departments")
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent(
      "Done"
    )
  })

  it("falls back to All departments when a saved department is gone", () => {
    window.localStorage.setItem(
      "wiki-move-filters:user-1",
      JSON.stringify({ dept: "dept-gone", status: "todo" })
    )
    renderTracker([row()])
    expect(
      screen.getByRole("combobox", { name: "Department" })
    ).toHaveTextContent("All departments")
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent(
      "To do"
    )
  })

  it("writes department and status picks to localStorage", async () => {
    const user = userEvent.setup()
    renderTracker([
      row(),
      row({ id: "hr", departmentId: "dept-hr", folderPath: "HR" }),
    ])
    await user.click(screen.getByRole("combobox", { name: "Department" }))
    await user.click(screen.getByRole("option", { name: "All departments" }))
    expect(
      JSON.parse(
        window.localStorage.getItem("wiki-move-filters:user-1") ?? "null"
      )
    ).toEqual({ dept: "all", status: "todo" })
  })

  it("does not read or write filter storage when the user id is missing", () => {
    const leftover = JSON.stringify({ dept: "all", status: "done" })
    window.localStorage.setItem("wiki-move-filters:", leftover)
    render(
      <WikiMoveTracker
        initialFilters={{
          dept: "unassigned",
          status: "todo",
          q: "",
        }}
        initialItems={[row()]}
        initialEvents={[]}
        departments={[{ id: "dept-hr", title: "Human Resources", sortOrder: 1 }]}
        names={{}}
        nodes={[]}
        archivedNodes={[]}
        signature="1"
        currentUserId="   "
        departmentIds={["dept-hr"]}
        defaultDepartmentId="unassigned"
        occupiedDepartmentIds={[null]}
      />
    )
    expect(
      screen.getByRole("combobox", { name: "Department" })
    ).toHaveTextContent("Unassigned")
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent(
      "To do"
    )
    expect(window.localStorage.getItem("wiki-move-filters:")).toBe(leftover)
  })

})
