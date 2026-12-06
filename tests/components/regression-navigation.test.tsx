// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  usePathname: () => "/wiki/1",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), refresh: vi.fn() }),
}))
vi.mock("@/components/wiki/wiki-repository-sidebar", () => ({
  WikiRepositorySidebar: () => (
    <a href="#wiki" onClick={(event) => event.preventDefault()}>
      Page navigation
    </a>
  ),
}))
vi.mock("@/components/wiki/wiki-alerts", () => ({ WikiAlerts: () => null }))

import { SidebarProvider } from "@/components/ui/sidebar"
import {
  WikiHeader,
  WikiRepositoryNavigation,
} from "@/components/wiki/wiki-navigation-shell"

afterEach(cleanup)

describe("mobile and restricted navigation", () => {
  it("opens the header Pages drawer and closes it on navigation and Escape", async () => {
    const user = userEvent.setup()
    render(
      <SidebarProvider>
        <WikiHeader nodes={[]} canManageWiki={false} />
        <WikiRepositoryNavigation nodes={[]} canManageWiki={false} />
      </SidebarProvider>
    )

    const pages = screen.getByRole("button", { name: "Pages" })
    expect(pages).toHaveAttribute("aria-expanded", "false")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(
      screen.queryByRole("button", { name: "Hide pages" })
    ).not.toBeInTheDocument()

    await user.click(pages)
    const dialog = screen.getByRole("dialog")
    expect(pages).toHaveAttribute("aria-expanded", "true")
    expect(
      within(dialog).getByRole("link", { name: "Page navigation" })
    ).toBeInTheDocument()
    expect(dialog.contains(document.activeElement)).toBe(true)

    await user.keyboard("{Escape}")
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
    expect(pages).toHaveAttribute("aria-expanded", "false")

    await user.click(pages)
    await user.click(
      within(screen.getByRole("dialog")).getByRole("link", {
        name: "Page navigation",
      })
    )
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument()
  })
})
