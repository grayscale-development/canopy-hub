"use client"

import * as React from "react"

import { createWikiAutosaveController } from "@/lib/wiki-autosave-controller"
import { registerWikiAutosaveHandlers } from "@/lib/wiki-autosave-guard"
import {
  WIKI_AUTOSAVE_KEEPALIVE_BYTES,
  WIKI_REINDEX_THROTTLE_MS,
  postWikiAutosave,
  postWikiAutosaveJson,
  type WikiAutosaveResult,
} from "@/lib/wiki-autosave"

export function useWikiAutosave({
  enabled,
  nodeId,
  initialVersion,
  editorSessionId,
}: {
  enabled: boolean
  nodeId: string
  initialVersion: number
  editorSessionId: string
}) {
  const controller = React.useMemo(
    () =>
      createWikiAutosaveController({
        initialVersion,
        editorSessionId,
        // The route drops the cache without pushing a new RSC payload into this
        // editor. A Server Action revalidate would remount BlockNote.
        save: (input) => postWikiAutosave({ nodeId, ...input }),
        schedule: (ms, fn) => {
          const id = window.setTimeout(fn, ms)
          return { cancel: () => window.clearTimeout(id) }
        },
        isOnline: () => navigator.onLine,
      }),
    // The controller keeps its own version after the first save. A new page remounts the editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodeId]
  )

  const [snapshot, setSnapshot] = React.useState(() => controller.getSnapshot())

  React.useEffect(() => controller.subscribe(setSnapshot), [controller])
  React.useEffect(() => {
    controller.revive()
    return () => {
      // Take the snapshot before destroy() sets stopped. A later pagehide
      // beacon of the same body is an idempotent replay.
      const input = controller.getSaveInput()
      if (input) {
        const body = JSON.stringify({ nodeId, ...input, reindex: true })
        if (new TextEncoder().encode(body).length <= WIKI_AUTOSAVE_KEEPALIVE_BYTES) {
          postWikiAutosaveJson("/api/wiki/autosave", body, true)
        }
      }
      controller.destroy()
    }
  }, [controller, nodeId])

  React.useEffect(() => {
    controller.setSessionId(editorSessionId)
  }, [controller, editorSessionId])

  React.useEffect(() => {
    if (!enabled) return
    return registerWikiAutosaveHandlers({
      shouldWarn: () => controller.getSnapshot().shouldWarn,
      flush: () => controller.flush(),
      beacon: () => {
        const input = controller.getSaveInput()
        if (!input) return
        const body = JSON.stringify({ nodeId, ...input, reindex: true })
        if (new TextEncoder().encode(body).length > WIKI_AUTOSAVE_KEEPALIVE_BYTES) return
        postWikiAutosaveJson("/api/wiki/autosave", body, true)
      },
    })
  }, [controller, enabled, nodeId])

  React.useEffect(() => {
    if (!snapshot.savedRecently) return
    const id = window.setTimeout(() => setSnapshot(controller.getSnapshot()), 5000)
    return () => window.clearTimeout(id)
  }, [controller, snapshot.savedRecently])

  React.useEffect(() => {
    if (!enabled || !snapshot.shouldWarn) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [enabled, snapshot.shouldWarn])

  React.useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault()
        void controller.flush()
      }
    }
    const onOnline = () => controller.onOnline()
    window.addEventListener("keydown", onKey)
    window.addEventListener("online", onOnline)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener("online", onOnline)
    }
  }, [controller, enabled])

  React.useEffect(() => {
    if (!enabled) return
    const reindex = (reason: "interval" | "session_end") => {
      postWikiAutosaveJson(
        "/api/wiki/autosave/reindex",
        JSON.stringify({ nodeId, reason }),
        true
      )
    }
    const onHidden = () => {
      if (document.visibilityState !== "hidden") return
      // Tab switches are not a session end. Index after the flush, and let
      // the 5-minute throttle skip a burst of hides.
      void controller.flush().finally(() => reindex("interval"))
    }
    const onPageHide = () => {
      const input = controller.getSaveInput()
      if (!input) {
        reindex("session_end")
        return
      }
      const body = JSON.stringify({ nodeId, ...input, reindex: true })
      if (new TextEncoder().encode(body).length > WIKI_AUTOSAVE_KEEPALIVE_BYTES) {
        void controller.flush().finally(() => reindex("session_end"))
        return
      }
      // One request so the server indexes the body it just committed.
      postWikiAutosaveJson("/api/wiki/autosave", body, true)
    }
    document.addEventListener("visibilitychange", onHidden)
    window.addEventListener("pagehide", onPageHide)
    const interval = window.setInterval(() => reindex("interval"), WIKI_REINDEX_THROTTLE_MS)
    return () => {
      const input = controller.getSaveInput()
      if (input) {
        const body = JSON.stringify({ nodeId, ...input, reindex: true })
        if (new TextEncoder().encode(body).length > WIKI_AUTOSAVE_KEEPALIVE_BYTES) {
          void controller.flush()
        } else {
          postWikiAutosaveJson("/api/wiki/autosave", body, true)
        }
      } else {
        reindex("session_end")
      }
      document.removeEventListener("visibilitychange", onHidden)
      window.removeEventListener("pagehide", onPageHide)
      window.clearInterval(interval)
    }
  }, [controller, enabled, nodeId])

  return {
    snapshot,
    noteChange: controller.noteChange,
    adoptBaseline: controller.adoptBaseline,
    acceptServer: controller.acceptServer,
    flush: controller.flush,
  }
}

export type { WikiAutosaveResult }
