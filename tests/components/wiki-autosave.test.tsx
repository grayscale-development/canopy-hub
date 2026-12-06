// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useEffect } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"

import { WikiNavigationGuard } from "@/components/wiki/wiki-navigation-guard"
import { SidebarProvider } from "@/components/ui/sidebar"
import { WikiHeader } from "@/components/wiki/wiki-navigation-shell"
import {
  WikiEditModeProvider,
  WikiEditModeToggle,
} from "@/components/wiki/wiki-edit-mode"
import { isAppNavigationClick } from "@/lib/wiki-autosave"
import {
  registerWikiAutosaveHandlers,
  requestWikiAutosaveLeave,
  resetWikiAutosaveGuardForTests,
} from "@/lib/wiki-autosave-guard"

const router = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn((href: string) => {
    window.history.pushState(null, "", href)
  }),
  replace: vi.fn(),
  back: vi.fn(),
}))

vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/wiki/1",
  useSearchParams: () => new URLSearchParams(),
}))

function LeaveHarness({
  flush,
  href = "/wiki/other",
}: {
  flush: () => Promise<"saved" | "clean" | "blocked">
  href?: string
}) {
  useEffect(() => {
    return registerWikiAutosaveHandlers({
      shouldWarn: () => true,
      flush,
    })
  }, [flush])
  return (
    <>
      <WikiNavigationGuard />
      <a href={href}>Other page</a>
    </>
  )
}

describe("wiki autosave navigation", () => {
  afterEach(() => {
    cleanup()
    resetWikiAutosaveGuardForTests()
    vi.clearAllMocks()
    window.history.pushState(null, "", "/wiki/1")
  })

  it("ignores modified clicks and same-page hashes", () => {
    const link = document.createElement("a")
    link.href = "/wiki/other"
    link.textContent = "Other"
    document.body.append(link)
    expect(
      isAppNavigationClick({
        defaultPrevented: false,
        button: 0,
        metaKey: false,
        altKey: false,
        ctrlKey: false,
        shiftKey: false,
        target: link,
      })
    ).toBe("/wiki/other")
    expect(
      isAppNavigationClick({
        defaultPrevented: false,
        button: 0,
        metaKey: true,
        altKey: false,
        ctrlKey: false,
        shiftKey: false,
        target: link,
      })
    ).toBeNull()
    link.setAttribute("href", "#section")
    expect(
      isAppNavigationClick({
        defaultPrevented: false,
        button: 0,
        metaKey: false,
        altKey: false,
        ctrlKey: false,
        shiftKey: false,
        target: link,
      })
    ).toBeNull()
    link.remove()
  })

  it("navigates after a clean flush and confirms when the flush fails", async () => {
    const user = userEvent.setup()
    const flush = vi.fn(async (): Promise<"saved" | "clean" | "blocked"> => "saved")
    const { rerender } = render(<LeaveHarness flush={flush} />)
    await user.click(screen.getByRole("link", { name: "Other page" }))
    expect(flush).toHaveBeenCalledTimes(1)
    expect(router.push).toHaveBeenCalledWith("/wiki/other")
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()

    flush.mockResolvedValue("blocked")
    rerender(<LeaveHarness flush={flush} href="/wiki/elsewhere" />)
    await user.click(screen.getByRole("link", { name: "Other page" }))
    expect(await screen.findByRole("alertdialog")).toBeVisible()
    expect(screen.getByText(/could not be saved/)).toBeVisible()
    expect(router.push).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole("button", { name: "Stay" }))
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument()
    await user.click(screen.getByRole("link", { name: "Other page" }))
    await user.click(screen.getByRole("button", { name: "Leave without saving" }))
    expect(router.push).toHaveBeenCalledTimes(2)
    expect(router.push).toHaveBeenLastCalledWith("/wiki/elsewhere")
  })

  it("proceeds immediately when nothing is pending", async () => {
    const proceed = vi.fn()
    await requestWikiAutosaveLeave({ href: "/wiki/2", proceed })
    expect(proceed).toHaveBeenCalledTimes(1)
  })

  it("asks before turning editor mode off when a save is blocked", async () => {
    const user = userEvent.setup()
    render(
      <WikiEditModeProvider canManageWiki>
        <WikiNavigationGuard />
        <WikiEditModeToggle />
      </WikiEditModeProvider>
    )
    await user.click(screen.getByRole("switch", { name: "Toggle wiki editor mode" }))
    expect(screen.getByRole("switch", { name: "Toggle wiki editor mode" })).toHaveAttribute(
      "aria-checked",
      "true"
    )
    const unregister = registerWikiAutosaveHandlers({
      shouldWarn: () => true,
      flush: async () => "blocked",
    })
    await user.click(screen.getByRole("switch", { name: "Toggle wiki editor mode" }))
    expect(await screen.findByTestId("wiki-leave-dialog")).toBeVisible()
    expect(
      screen.getByRole("switch", { hidden: true, name: "Toggle wiki editor mode" })
    ).toHaveAttribute("aria-checked", "true")
    await user.click(screen.getByRole("button", { name: "Leave without saving" }))
    expect(screen.getByRole("switch", { name: "Toggle wiki editor mode" })).toHaveAttribute(
      "aria-checked",
      "false"
    )
    unregister()
  })

  it("keeps the pages drawer open when closing it cannot save", async () => {
    const user = userEvent.setup()
    window.history.pushState(null, "", "/wiki/1")
    const unregister = registerWikiAutosaveHandlers({
      shouldWarn: () => true,
      flush: async () => "blocked",
    })
    render(
      <SidebarProvider>
        <WikiEditModeProvider canManageWiki={false}>
          <WikiHeader nodes={[]} canManageWiki={false} />
        </WikiEditModeProvider>
      </SidebarProvider>
    )
    await user.click(screen.getByRole("button", { name: "Pages" }))
    expect(screen.getByRole("dialog", { name: "Pages" })).toBeVisible()
    await user.keyboard("{Escape}")
    expect(await screen.findByTestId("wiki-leave-dialog")).toBeVisible()
    expect(screen.getByRole("dialog", { name: "Pages" })).toBeVisible()
    unregister()
  })
})
