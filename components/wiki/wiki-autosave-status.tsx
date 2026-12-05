"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { copyWikiAutosaveText, wikiAutosaveLabel, type WikiAutosavePhase } from "@/lib/wiki-autosave"

export function WikiAutosaveStatus({
  phase,
  savedRecently = false,
  message = "",
  plainText = "",
  getPlainText,
  onRetry,
  onLoadLatest,
}: {
  phase: WikiAutosavePhase
  savedRecently?: boolean
  message?: string
  plainText?: string
  getPlainText?: () => string
  onRetry?: () => void
  onLoadLatest?: () => void
}) {
  const router = useRouter()
  const [confirmLoad, setConfirmLoad] = React.useState(false)
  const [copyState, setCopyState] = React.useState("")
  const label = wikiAutosaveLabel(phase, savedRecently, message)
  const retry = phase === "offline" || phase === "retrying"
  const announce =
    phase === "failed" || phase === "offline" || phase === "conflict" || phase === "retrying"

  async function copy() {
    try {
      await copyWikiAutosaveText(getPlainText ? getPlainText() : plainText)
      setCopyState("Copied")
    } catch {
      setCopyState("Could not copy")
    }
  }

  return (
    <>
      {phase === "conflict" ? (
        <div
          data-testid="wiki-autosave-conflict"
          className="fixed inset-x-3 bottom-24 z-40 grid gap-3 rounded-lg bg-background p-3 text-sm shadow-xl sm:inset-x-auto sm:right-6 sm:w-96"
        >
          <p>{message || "Someone else changed this page. Your changes are still in the editor."}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
              Copy my changes
            </Button>
            <Button type="button" size="sm" onClick={() => setConfirmLoad(true)}>
              Load latest version
            </Button>
            <a
              href="#wiki-version-history"
              className="inline-flex h-9 items-center text-sm text-muted-foreground underline"
            >
              Version history
            </a>
          </div>
          {copyState ? <p className="text-xs text-muted-foreground">{copyState}</p> : null}
        </div>
      ) : null}
      <div
        data-testid="wiki-autosave-status"
        data-milo-avoid="bottom-right"
        className="fixed inset-x-3 bottom-6 z-40 flex min-h-11 flex-wrap items-center gap-2 rounded-lg bg-background p-2 shadow-xl sm:inset-x-auto sm:right-6"
      >
        <p
          aria-live={announce ? "polite" : "off"}
          className="min-w-0 flex-1 px-2 text-sm text-muted-foreground"
        >
          {label}
        </p>
        {retry && onRetry ? (
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            Retry now
          </Button>
        ) : null}
      </div>
      <Dialog open={confirmLoad} onOpenChange={setConfirmLoad}>
        <DialogContent role="alertdialog">
          <DialogHeader>
            <DialogTitle>Load the latest version?</DialogTitle>
            <DialogDescription>
              This replaces the text in the editor with the saved page. Copy your changes first if you still need them.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmLoad(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              onClick={() => {
                setConfirmLoad(false)
                if (onLoadLatest) onLoadLatest()
                else router.refresh()
              }}
            >
              Load latest version
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
