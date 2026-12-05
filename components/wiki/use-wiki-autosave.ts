"use client"

import * as React from "react"

import { autosaveWikiPageAction } from "@/app/wiki/autosave-actions"
import { createWikiAutosaveController } from "@/lib/wiki-autosave-controller"
import { registerWikiAutosaveHandlers } from "@/lib/wiki-autosave-guard"
import {
  WIKI_AUTOSAVE_KEEPALIVE_BYTES,
  WIKI_REINDEX_THROTTLE_MS,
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
        save: (input) => autosaveWikiPageAction({ nodeId, ...input }),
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
  React.useEffect(() => () => controller.destroy(), [controller])

  React.useEffect(() => {
    controller.setSessionId(editorSessionId)
  }, [controller, editorSessionId])

  React.useEffect(() => {
    if (!enabled) return
    return registerWikiAutosaveHandlers({
      shouldWarn: () => controller.getSnapshot().shouldWarn,
      flush: () => controller.flush(),
    })
  }, [controller, enabled])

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
      void controller.flush()
      reindex("session_end")
    }
    const onPageHide = () => {
      reindex("session_end")
      const input = controller.getSaveInput()
      if (!input) return
      const body = JSON.stringify({ nodeId, ...input })
      if (new TextEncoder().encode(body).length > WIKI_AUTOSAVE_KEEPALIVE_BYTES) {
        void controller.flush()
        return
      }
      postWikiAutosaveJson("/api/wiki/autosave", body, true)
    }
    document.addEventListener("visibilitychange", onHidden)
    window.addEventListener("pagehide", onPageHide)
    const interval = window.setInterval(() => reindex("interval"), WIKI_REINDEX_THROTTLE_MS)
    return () => {
      document.removeEventListener("visibilitychange", onHidden)
      window.removeEventListener("pagehide", onPageHide)
      window.clearInterval(interval)
      reindex("session_end")
    }
  }, [controller, enabled, nodeId])

  return {
    snapshot,
    noteChange: controller.noteChange,
    adoptBaseline: controller.adoptBaseline,
    flush: controller.flush,
  }
}

export type { WikiAutosaveResult }
