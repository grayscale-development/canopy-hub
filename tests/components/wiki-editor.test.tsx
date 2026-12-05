// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useEffect, useRef } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import {
  WikiEditModeProvider,
  WikiEditModeToggle,
} from "@/components/wiki/wiki-edit-mode"
import { toast } from "sonner"
import { updateWikiNodeStatusAction } from "@/app/wiki/actions"
import { WikiEditor } from "@/components/wiki/wiki-editor"
import { resetWikiEditorSessionsForTests } from "@/lib/wiki-autosave"
import type { WikiNodeRow } from "@/lib/wiki"

const blockNoteState = vi.hoisted(() => ({
  onChange: () => () => undefined,
  emitMountChange: true,
  nextDocument: [{ type: "paragraph", content: "Updated wiki content." }],
  document: [
    {
      type: "paragraph",
      content: "Cancel a loan by completing the required fields.",
    },
  ],
  replaceBlocks: () => undefined,
}))

vi.mock("@blocknote/react", () => ({
  useCreateBlockNote: vi.fn(() => blockNoteState),
  SuggestionMenuController: () => null,
  getDefaultReactSlashMenuItems: () => [],
}))

vi.mock("@blocknote/shadcn", () => ({
  BlockNoteView: ({
    editable,
    onChange,
  }: {
    editable?: boolean
    onChange?: () => void
  }) => {
    const initialOnChange = useRef(onChange)
    useEffect(() => {
      // The real editor may emit an initialization change when it mounts.
      // New empty pages do not always get that event before the first paste.
      if (blockNoteState.emitMountChange) {
        initialOnChange.current?.()
      }
    }, [])

    return (
      <button
        type="button"
        data-testid="blocknote-view"
        data-editable={String(editable)}
        onClick={() => {
          blockNoteState.document = blockNoteState.nextDocument
          onChange?.()
        }}
      />
    )
  },
}))

const router = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  back: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/wiki/1",
  useSearchParams: () => new URLSearchParams(),
}))

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}))

vi.mock("sonner", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}))

vi.mock("@/app/wiki/actions", () => ({
  updateWikiNodeTagsAction: vi.fn(async () => ({
    ok: true,
    message: "Tags updated.",
  })),
  updateWikiNodeStatusAction: vi.fn(async () => ({
    ok: true,
    message: "Status updated.",
  })),
}))

const autosaveQueue = vi.hoisted(() => ({
  responders: [] as Array<() => Response | Promise<Response>>,
}))

function savedResponse(
  contentVersion: number,
  revisionId = "revision-1",
  coalesced = false
) {
  return Response.json({ ok: true, contentVersion, revisionId, coalesced })
}

function installAutosaveFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes("/api/wiki/autosave/reindex")) {
        return Response.json({ ok: true, status: "current" })
      }
      if (!href.includes("/api/wiki/autosave")) {
        throw new Error(`unexpected fetch ${href}`)
      }
      const next = autosaveQueue.responders.shift()
      if (next) return next()
      return savedResponse(1)
    })
  )
}

function autosaveCalls() {
  return vi.mocked(fetch).mock.calls.filter((call) => {
    const href = String(call[0])
    return href.includes("/api/wiki/autosave") && !href.includes("reindex")
  })
}

function autosaveBody(index: number) {
  const init = autosaveCalls()[index]?.[1] as RequestInit | undefined
  return JSON.parse(String(init?.body)) as { blocks: unknown; editSeq: number }
}

const node: WikiNodeRow = {
  short_id: 1,
  id: "node-1",
  parent_id: null,
  type: "page",
  slug: "cancel-a-loan",
  title: "Cancel a Loan",
  status: "draft",
  sort_order: 0,
  current_revision_id: "revision-1",
  created_by: "user-1",
  updated_by: "user-1",
  created_at: "2026-07-29T00:00:00.000Z",
  updated_at: "2026-07-29T00:00:00.000Z",
}

const revision = {
  id: "revision-1",
  node_id: "node-1",
  blocks: blockNoteState.document,
  plain_text: "Cancel a loan by completing the required fields.",
  change_note: null,
  created_by: "user-1",
  created_at: "2026-07-29T00:00:00.000Z",
}

describe("WikiEditor", () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    vi.clearAllMocks()
    autosaveQueue.responders = []
    resetWikiEditorSessionsForTests()
    installAutosaveFetch()
    window.localStorage.clear()
    blockNoteState.emitMountChange = true
    blockNoteState.nextDocument = [
      { type: "paragraph", content: "Updated wiki content." },
    ]
    blockNoteState.document = [
      {
        type: "paragraph",
        content: "Cancel a loan by completing the required fields.",
      },
    ]
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(224)
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400)
  })

  it("keeps managers in view mode until they switch to edit mode", async () => {
    const user = userEvent.setup()
    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditModeToggle />
        <WikiEditor
          node={node}
          revision={revision}
          canManage
          showStatusControl
        />
      </WikiEditModeProvider>
    )

    expect(screen.getByText("Editor Mode")).toBeInTheDocument()
    expect(screen.getByTestId("blocknote-view")).toHaveAttribute(
      "data-editable",
      "false"
    )

    expect(
      screen.queryByRole("button", { name: "Edit page tags" })
    ).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Draft" })
    ).not.toBeInTheDocument()
    await user.click(
      screen.getByRole("switch", { name: "Toggle wiki editor mode" })
    )

    expect(
      screen.getByRole("switch", { name: "Toggle wiki editor mode" })
    ).toHaveAttribute("aria-checked", "true")
    expect(window.localStorage.getItem("wiki-edit-mode")).toBe("edit")
    expect(screen.getByTestId("blocknote-view")).toHaveAttribute(
      "data-editable",
      "true"
    )
    expect(
      screen.queryByRole("button", { name: "Check for duplicates" })
    ).not.toBeInTheDocument()
  })

  it("scrolls to heading paths without writing ids while editing", async () => {
    const user = userEvent.setup()
    const { container } = render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditModeToggle />
        <WikiEditor node={node} revision={revision} canManage />
      </WikiEditModeProvider>
    )
    const surface = container.querySelector(".wiki-blocknote-surface")!
    const parent = document.createElement("h1")
    parent.textContent = "Parent"
    const child = document.createElement("h2")
    child.textContent = "Child"
    await act(async () => surface.append(parent, child))
    await waitFor(() => expect(child.id).toBe("parent-child"))

    await user.click(
      screen.getByRole("switch", { name: "Toggle wiki editor mode" })
    )
    const replacement = document.createElement("h2")
    replacement.textContent = "New Child"
    replacement.scrollIntoView = vi.fn()
    await act(async () => child.replaceWith(replacement))
    expect(replacement.hasAttribute("id")).toBe(false)

    try {
      window.history.replaceState(null, "", "#parent-new-child")
      await act(async () => window.dispatchEvent(new Event("hashchange")))
      expect(replacement.scrollIntoView).toHaveBeenCalledOnce()
      expect(replacement.hasAttribute("id")).toBe(false)

      await user.click(
        screen.getByRole("switch", { name: "Toggle wiki editor mode" })
      )
      await waitFor(() => expect(replacement.id).toBe("parent-new-child"))
    } finally {
      window.history.replaceState(null, "", window.location.pathname)
    }
  })

  it("ignores saved edit mode when the user lacks wiki edit permission", () => {
    window.localStorage.setItem("wiki-edit-mode", "edit")

    render(
      <WikiEditModeProvider canManageWiki={false}>
        <WikiEditModeToggle />
        <WikiEditor
          node={node}
          revision={revision}
          canManage
          showStatusControl
        />
      </WikiEditModeProvider>
    )

    expect(
      screen.getByRole("switch", { name: "Toggle wiki editor mode" })
    ).toBeDisabled()
    expect(screen.getByTestId("blocknote-view")).toHaveAttribute(
      "data-editable",
      "false"
    )
  })

  it("places the AI Update control immediately after the page status", () => {
    window.localStorage.setItem("wiki-edit-mode", "edit")
    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditor
          node={node}
          revision={revision}
          canManage
          showStatusControl
          createAction={<button type="button">AI Update</button>}
        />
      </WikiEditModeProvider>
    )

    const aiUpdate = screen.getByRole("button", { name: "AI Update" })
    const status = screen.getByRole("button", { name: "Draft" })
    expect(
      status.compareDocumentPosition(aiUpdate) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it("confirms a status change and leaves it unchanged on cancel", async () => {
    const user = userEvent.setup()
    window.localStorage.setItem("wiki-edit-mode", "edit")
    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditor
          node={node}
          revision={revision}
          canManage
          showStatusControl
        />
      </WikiEditModeProvider>
    )
    await user.click(screen.getByRole("button", { name: "Draft" }))
    await user.click(screen.getByRole("menuitem", { name: "Published" }))
    await user.click(screen.getByRole("button", { name: "Cancel" }))
    expect(updateWikiNodeStatusAction).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Draft" }))
    await user.click(screen.getByRole("menuitem", { name: "Published" }))
    await user.click(screen.getByRole("button", { name: "Confirm" }))
    await waitFor(() =>
      expect(updateWikiNodeStatusAction).toHaveBeenCalledTimes(1)
    )
    const data = vi.mocked(updateWikiNodeStatusAction).mock.calls[0][0]
    expect(data.get("status")).toBe("published")
    const published = screen.getByRole("button", { name: "Published" })
    expect(published).toHaveClass("text-success")
    await user.click(published)
    expect(
      screen.getByRole("menuitem", { name: "Published" }).querySelector("span")
    ).toHaveClass("text-success")
  })

  it("searches, selects, and creates page tags", async () => {
    const user = userEvent.setup()
    render(
      <WikiEditor
        node={node}
        revision={revision}
        canManage
        availableTags={["Assets", "Credit", "Income"].map((name) => ({
          id: name,
          name,
          scope: "global",
          section_id: null,
        }))}
      />
    )

    await user.click(screen.getByRole("button", { name: "Edit page tags" }))

    const searchInput = await screen.findByRole("textbox", {
      name: "Search or create a tag",
    })
    expect(searchInput).toHaveFocus()
    expect(screen.getByRole("button", { name: "Assets, Global" })).toBeVisible()

    await user.type(searchInput, "cred")
    expect(screen.getByRole("button", { name: "Credit, Global" })).toBeVisible()
    expect(
      screen.queryByRole("button", { name: "Assets, Global" })
    ).not.toBeInTheDocument()

    await user.click(screen.getByRole("button", { name: "Credit, Global" }))
    expect(
      screen.getByRole("button", { name: "Credit, Global" })
    ).toHaveAttribute("aria-pressed", "true")
    expect(
      screen.getByRole("button", { name: "Remove Credit, global tag" })
    ).toBeVisible()

    await user.clear(searchInput)
    await user.type(searchInput, "Policies")
    await user.click(screen.getByRole("button", { name: /Create “Policies”/ }))
    expect(
      screen.getByRole("button", { name: "Remove Policies, global tag" })
    ).toBeVisible()
  })

  it("keeps the draft editable and shows a recoverable error when saving fails", async () => {
    const user = userEvent.setup()
    autosaveQueue.responders.push(() => {
      throw new Error("Body exceeded 1 MB limit.")
    })
    window.localStorage.setItem("wiki-edit-mode", "edit")

    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditor
          node={node}
          revision={revision}
          canManage
          showStatusControl
        />
      </WikiEditModeProvider>
    )

    expect(
      screen.queryByRole("button", { name: "Save Changes" })
    ).not.toBeInTheDocument()
    await user.click(screen.getByTestId("blocknote-view"))
    expect(await screen.findByText("Saving…")).toBeVisible()
    expect(
      await screen.findByText("This page is too large to save.", undefined, {
        timeout: 4000,
      })
    ).toBeVisible()
    expect(autosaveCalls()).toHaveLength(1)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(autosaveCalls()).toHaveLength(1)
    expect(
      screen.queryByRole("button", { name: "Retry now" })
    ).not.toBeInTheDocument()
    expect(screen.getByTestId("blocknote-view")).toHaveAttribute(
      "data-editable",
      "true"
    )
  })

  it("warns before leaving a dirty page and clears the warning after autosave", async () => {
    const user = userEvent.setup()
    window.localStorage.setItem("wiki-edit-mode", "edit")
    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditor node={node} revision={revision} canManage />
      </WikiEditModeProvider>
    )
    await user.click(screen.getByTestId("blocknote-view"))
    expect(screen.getByText("Saving…")).toBeVisible()
    const dirtyEvent = new Event("beforeunload", { cancelable: true })
    window.dispatchEvent(dirtyEvent)
    expect(dirtyEvent.defaultPrevented).toBe(true)
    await waitFor(
      () => {
        expect(screen.getByTestId("wiki-autosave-status")).toHaveTextContent(
          /Saved/
        )
        const cleanEvent = new Event("beforeunload", { cancelable: true })
        window.dispatchEvent(cleanEvent)
        expect(cleanEvent.defaultPrevented).toBe(false)
      },
      { timeout: 4000 }
    )
    expect(toast.success).not.toHaveBeenCalledWith("Saved")
  })

  it("saves the latest edit once the in-flight save finishes", async () => {
    const user = userEvent.setup()
    let resolveSave: (result: {
      ok: true
      contentVersion: number
      revisionId: string
      coalesced: boolean
    }) => void = () => {
      throw new Error("Save resolver was not initialized.")
    }
    autosaveQueue.responders.push(
      () =>
        new Promise((resolve) => {
          resolveSave = (result) => resolve(Response.json(result))
        }),
      () => savedResponse(2, "revision-2", true)
    )
    window.localStorage.setItem("wiki-edit-mode", "edit")
    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditor node={node} revision={revision} canManage />
      </WikiEditModeProvider>
    )
    await user.click(screen.getByTestId("blocknote-view"))
    await waitFor(() => expect(autosaveCalls()).toHaveLength(1), {
      timeout: 4000,
    })
    blockNoteState.nextDocument = [
      { type: "paragraph", content: "More changes during save" },
    ]
    await user.click(screen.getByTestId("blocknote-view"))
    await act(async () =>
      resolveSave({
        ok: true,
        contentVersion: 1,
        revisionId: "revision-1",
        coalesced: false,
      })
    )
    await waitFor(() => expect(autosaveCalls()).toHaveLength(2))
    expect(autosaveBody(1).blocks).toEqual(blockNoteState.nextDocument)
    expect(autosaveBody(1).editSeq).toBeGreaterThan(autosaveBody(0).editSeq)
  })

  it("flushes a pasted page with Ctrl+S and ignores editor initialization", async () => {
    const user = userEvent.setup()
    blockNoteState.emitMountChange = false
    blockNoteState.document = [{ type: "paragraph", content: "" }]
    window.localStorage.setItem("wiki-edit-mode", "edit")

    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditor node={node} revision={null} canManage />
      </WikiEditModeProvider>
    )

    expect(screen.queryByRole("button", { name: "Save Changes" })).not.toBeInTheDocument()
    expect(screen.getByText("Saved")).toBeVisible()

    blockNoteState.nextDocument = [
      { type: "paragraph", content: "Pasted funding checklist text." },
    ]
    await user.click(screen.getByTestId("blocknote-view"))
    expect(screen.getByText("Saving…")).toBeVisible()
    const shortcut = new KeyboardEvent("keydown", {
      key: "s",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    })
    window.dispatchEvent(shortcut)
    expect(shortcut.defaultPrevented).toBe(true)
    await waitFor(() => expect(autosaveCalls()).toHaveLength(1))
    expect(autosaveBody(0).blocks).toEqual(blockNoteState.nextDocument)
  })

  it("does not autosave after only the editor's initialization change", async () => {
    window.localStorage.setItem("wiki-edit-mode", "edit")
    blockNoteState.document = [{ type: "paragraph", content: "" }]

    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditor node={node} revision={null} canManage />
      </WikiEditModeProvider>
    )

    expect(screen.queryByRole("button", { name: "Save Changes" })).not.toBeInTheDocument()
    expect(screen.getByText("Saved")).toBeVisible()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1800))
    })
    expect(autosaveCalls()).toHaveLength(0)
  })

  it("stops autosave and shows conflict actions when the version is stale", async () => {
    const user = userEvent.setup()
    autosaveQueue.responders.push(() =>
      Response.json({
        ok: false,
        code: "conflict",
        retryable: false,
        message:
          "Someone else changed this page. Your changes are still in the editor.",
        contentVersion: 4,
        revisionId: "other",
      })
    )
    window.localStorage.setItem("wiki-edit-mode", "edit")
    render(
      <WikiEditModeProvider canManageWiki>
        <WikiEditor node={node} revision={revision} canManage />
      </WikiEditModeProvider>
    )
    await user.click(screen.getByTestId("blocknote-view"))
    expect(
      await screen.findByText(
        "Someone else changed this page. Your changes are still in the editor.",
        undefined,
        { timeout: 4000 }
      )
    ).toBeVisible()
    expect(screen.getByRole("button", { name: "Copy my changes" })).toBeVisible()
    expect(screen.getByRole("button", { name: "Load latest version" })).toBeVisible()
    expect(screen.getByRole("link", { name: "Version history" })).toHaveAttribute(
      "href",
      "#wiki-version-history"
    )
    blockNoteState.nextDocument = [{ type: "paragraph", content: "Still local" }]
    await user.click(screen.getByTestId("blocknote-view"))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1800))
    })
    expect(autosaveCalls()).toHaveLength(1)
  })
})
