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
import { isAppNavigationClick } from "@/lib/wiki-autosave"
import {
  beaconWikiAutosave,
  onWikiAutosaveConfirm,
  requestWikiAutosaveLeave,
  wikiAutosaveShouldWarn,
  type WikiAutosaveLeaveRequest,
} from "@/lib/wiki-autosave-guard"

export function WikiNavigationGuard() {
  const router = useRouter()
  const [pending, setPending] = React.useState<WikiAutosaveLeaveRequest | null>(null)

  React.useEffect(() => {
    return onWikiAutosaveConfirm((request) => {
      setPending(request)
    })
  }, [])

  React.useEffect(() => {
    function onClick(event: MouseEvent) {
      const href = isAppNavigationClick(event)
      if (!href) return
      const target = event.target
      // Links inside the document are editing gestures, not navigation.
      if (target instanceof Element && target.closest(".wiki-blocknote-surface")) return
      // Readers and clean editors keep Next's own <Link> behavior.
      if (!wikiAutosaveShouldWarn()) return
      event.preventDefault()
      event.stopPropagation()
      void requestWikiAutosaveLeave({
        href,
        proceed: () => {
          router.push(href)
        },
      })
    }

    function onPopState() {
      // App Router has already committed this history entry. Pushing the old
      // URL back leaves the address bar and the tree disagreeing. Save and
      // let the navigation finish.
      if (!wikiAutosaveShouldWarn()) return
      beaconWikiAutosave()
    }

    document.addEventListener("click", onClick, true)
    window.addEventListener("popstate", onPopState)
    return () => {
      document.removeEventListener("click", onClick, true)
      window.removeEventListener("popstate", onPopState)
    }
  }, [router])

  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null)
      }}
    >
      <DialogContent role="alertdialog" data-testid="wiki-leave-dialog">
        <DialogHeader>
          <DialogTitle>Leave without saving?</DialogTitle>
          <DialogDescription>
            Your latest changes could not be saved. They stay in this editor if you stay.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setPending(null)}>
            Stay
          </Button>
          <Button
            type="button"
            onClick={() => {
              if (!pending) return
              const request = pending
              setPending(null)
              // Navigation proceeds arm bypass themselves. Arming here leaks
              // into the next leave when proceed only closes the editor.
              request.proceed()
            }}
          >
            Leave without saving
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
