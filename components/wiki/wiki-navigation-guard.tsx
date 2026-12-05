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
  armWikiAutosaveBypass,
  onWikiAutosaveConfirm,
  requestWikiAutosaveLeave,
  sameWikiPlace,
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
    const originalPush = history.pushState.bind(history)
    const originalReplace = history.replaceState.bind(history)
    let suppress = false
    let stayUrl = window.location.href

    function allow(url: string | URL | null | undefined) {
      if (url == null) return true
      const next = new URL(String(url), window.location.href).href
      return sameWikiPlace(window.location.href, next)
    }

    function intercept(
      original: History["pushState"],
      data: unknown,
      unused: string,
      url?: string | URL | null
    ) {
      if (suppress || allow(url)) {
        original(data, unused, url)
        stayUrl = window.location.href
        return
      }
      const next = new URL(String(url), window.location.href).href
      void requestWikiAutosaveLeave({
        href: next,
        proceed: () => {
          // `suppress` stops this write from starting another leave. Arming
          // bypass here would skip the next real navigation.
          suppress = true
          original(data, unused, url)
          suppress = false
          stayUrl = window.location.href
        },
      })
    }

    history.pushState = (data, unused, url) => {
      intercept(originalPush, data, unused, url)
    }
    history.replaceState = (data, unused, url) => {
      intercept(originalReplace, data, unused, url)
    }

    function onClick(event: MouseEvent) {
      const href = isAppNavigationClick(event)
      if (!href) return
      event.preventDefault()
      event.stopPropagation()
      void requestWikiAutosaveLeave({
        href,
        proceed: () => {
          armWikiAutosaveBypass()
          router.push(href)
        },
      })
    }

    function onPopState() {
      if (suppress) return
      const attempted = window.location.href
      if (sameWikiPlace(stayUrl, attempted)) {
        stayUrl = attempted
        return
      }
      suppress = true
      originalPush(history.state, "", stayUrl)
      suppress = false
      void requestWikiAutosaveLeave({
        href: attempted,
        proceed: () => {
          armWikiAutosaveBypass()
          window.location.assign(attempted)
        },
      })
    }

    document.addEventListener("click", onClick, true)
    window.addEventListener("popstate", onPopState)
    return () => {
      history.pushState = originalPush
      history.replaceState = originalReplace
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
