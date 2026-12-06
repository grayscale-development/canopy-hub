"use client"

import * as React from "react"

if (typeof window !== "undefined") {
  window.localStorage.setItem("wiki-edit-mode", "edit")
}

import { SidebarProvider } from "@/components/ui/sidebar"
import { WikiAutosaveStatus } from "@/components/wiki/wiki-autosave-status"
import { WikiEditor } from "@/components/wiki/wiki-editor"
import { WikiEditModeProvider } from "@/components/wiki/wiki-edit-mode"
import { WikiNavigationGuard } from "@/components/wiki/wiki-navigation-guard"
import { WikiHeader } from "@/components/wiki/wiki-navigation-shell"
import { registerWikiAutosaveHandlers, requestWikiAutosaveLeave } from "@/lib/wiki-autosave-guard"
import type { WikiNodeRow, WikiRevisionRow } from "@/lib/wiki"

const node = {
  id: "10000000-0000-4000-8000-000000000001",
  short_id: 1,
  parent_id: null,
  type: "page",
  slug: "cancel-a-loan",
  title: "Cancel a Loan",
  status: "published",
  sort_order: 0,
  current_revision_id: "20000000-0000-4000-8000-000000000001",
  content_version: 1,
  created_by: null,
  updated_by: null,
  created_at: "2026-12-04T00:00:00.000Z",
  updated_at: "2026-12-04T00:00:00.000Z",
} satisfies WikiNodeRow

const revision = {
  id: "20000000-0000-4000-8000-000000000001",
  node_id: node.id,
  blocks: [
    {
      type: "paragraph",
      content: "Cancel a loan by completing the required fields.",
    },
  ],
  plain_text: "Cancel a loan by completing the required fields.",
  change_note: null,
  created_by: null,
  created_at: "2026-12-04T00:00:00.000Z",
} satisfies WikiRevisionRow

function PageTitle() {
  return <h1 className="text-4xl font-bold text-[#3F3F3F]">Cancel a Loan</h1>
}

function BlockedLeave({ open }: { open: boolean }) {
  React.useEffect(() => {
    return registerWikiAutosaveHandlers({
      shouldWarn: () => true,
      flush: async () => "blocked",
    })
  }, [])
  React.useEffect(() => {
    if (!open) return
    void requestWikiAutosaveLeave({ href: "/wiki", proceed: () => undefined })
  }, [open])
  return null
}

export function WikiAutosaveHarness({ state }: { state: string }) {
  if (state === "drawer") {
    return (
      <SidebarProvider>
        <WikiEditModeProvider canManageWiki={false}>
          <div className="min-h-screen bg-white">
            <WikiHeader nodes={[]} canManageWiki={false} />
            <main className="p-6">
              <PageTitle />
            </main>
            <BlockedLeave open={false} />
          </div>
        </WikiEditModeProvider>
      </SidebarProvider>
    )
  }

  if (state === "leave") {
    return (
      <div className="min-h-screen bg-white p-6">
        <PageTitle />
        <WikiNavigationGuard />
        <BlockedLeave open />
      </div>
    )
  }

  if (state === "saved") {
    return (
      <WikiEditModeProvider canManageWiki>
        <div className="min-h-screen bg-white p-6">
          <WikiEditor node={node} revision={revision} canManage />
        </div>
      </WikiEditModeProvider>
    )
  }

  const phase =
    state === "saving" ? "saving" : state === "conflict" ? "conflict" : "retrying"
  return (
    <div className="min-h-screen bg-white p-6">
      <PageTitle />
      <WikiAutosaveStatus
        phase={phase}
        message={
          phase === "conflict"
            ? "Someone else changed this page. Your changes are still in the editor."
            : "Save failed – retrying"
        }
        plainText="Cancel a loan by completing the required fields."
        onRetry={() => undefined}
      />
    </div>
  )
}
