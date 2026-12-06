import {
  WIKI_AUTOSAVE_IDLE_MS,
  WIKI_AUTOSAVE_MAX_BYTES,
  WIKI_AUTOSAVE_SAVED_RECENTLY_MS,
  classifyWikiAutosaveError,
  wikiAutosaveBackoffMs,
  wikiAutosaveFailure,
  type WikiAutosavePhase,
  type WikiAutosaveResult,
} from "@/lib/wiki-autosave"

export type WikiAutosaveSaveInput = {
  blocks: unknown
  expectedVersion: number
  editorSessionId: string
  editSeq: number
}

export type WikiAutosaveFlushResult = "saved" | "clean" | "blocked"

export type WikiAutosaveSnapshot = {
  phase: WikiAutosavePhase
  message: string
  savedRecently: boolean
  contentVersion: number
  revisionId: string | null
  shouldWarn: boolean
  retryable: boolean
  blocks: unknown
}

type Timer = { cancel: () => void }

export function createWikiAutosaveController(options: {
  initialVersion: number
  editorSessionId: string
  save: (input: WikiAutosaveSaveInput) => Promise<WikiAutosaveResult>
  schedule: (ms: number, fn: () => void) => Timer
  now?: () => number
  random?: () => number
  isOnline?: () => boolean
  idleMs?: number
  onChange?: (snapshot: WikiAutosaveSnapshot) => void
}) {
  const now = options.now ?? (() => Date.now())
  const random = options.random ?? Math.random
  const isOnline = options.isOnline ?? (() => true)
  const idleMs = options.idleMs ?? WIKI_AUTOSAVE_IDLE_MS
  let onChange = options.onChange
  let sessionId = options.editorSessionId
  let version = options.initialVersion
  let revisionId: string | null = null
  let phase: WikiAutosavePhase = "saved"
  let message = ""
  let retryable = false
  let dirty = false
  let stopped = false
  let attempt = 0
  let savedAt: number | null = null
  let latestBlocks: unknown = []
  let lastSavedJson: string | null = null
  let editSeq = 0
  let running: Promise<void> | null = null
  let rerun = false
  let idleTimer: Timer | null = null
  let retryTimer: Timer | null = null
  const listeners = new Set<(snapshot: WikiAutosaveSnapshot) => void>()

  function cancelIdle() {
    idleTimer?.cancel()
    idleTimer = null
  }

  function cancelRetry() {
    retryTimer?.cancel()
    retryTimer = null
  }

  function snapshot(): WikiAutosaveSnapshot {
    const savedRecently =
      phase === "saved" &&
      savedAt != null &&
      now() - savedAt < WIKI_AUTOSAVE_SAVED_RECENTLY_MS
    const shouldWarn =
      stopped ||
      dirty ||
      running !== null ||
      phase === "offline" ||
      phase === "retrying" ||
      phase === "failed" ||
      phase === "conflict" ||
      phase === "saving"
    return {
      phase,
      message,
      savedRecently,
      contentVersion: version,
      revisionId,
      shouldWarn,
      retryable,
      blocks: latestBlocks,
    }
  }

  function emit() {
    const next = snapshot()
    onChange?.(next)
    for (const listener of listeners) listener(next)
  }

  function armIdle() {
    if (stopped) return
    cancelIdle()
    idleTimer = options.schedule(idleMs, () => {
      idleTimer = null
      cancelRetry()
      void kick()
    })
  }

  function scheduleRetry(next: "offline" | "retrying") {
    phase = next
    message = next === "offline" ? "Offline – retrying" : "Save failed – retrying"
    retryable = true
    const delay = wikiAutosaveBackoffMs(attempt, random)
    attempt += 1
    cancelRetry()
    retryTimer = options.schedule(delay, () => {
      retryTimer = null
      void kick()
    })
    emit()
  }

  async function performOnce(): Promise<"ok" | "stop" | "retry" | "clean"> {
    if (!dirty) {
      // Undo back to the last saved body used to leave phase on "retrying"
      // with no timer, which kept the leave warning up.
      if (phase === "retrying" || phase === "offline") {
        cancelRetry()
        attempt = 0
        phase = "saved"
        message = ""
        retryable = false
        emit()
      }
      return "clean"
    }
    if (!isOnline()) {
      scheduleRetry("offline")
      return "retry"
    }
    const snapshotBlocks = JSON.parse(JSON.stringify(latestBlocks)) as unknown
    const snapshotSeq = editSeq
    const json = JSON.stringify(snapshotBlocks)
    if (new TextEncoder().encode(json).length > WIKI_AUTOSAVE_MAX_BYTES) {
      stopped = true
      phase = "failed"
      message = wikiAutosaveFailure("too_large").message
      retryable = false
      emit()
      return "stop"
    }
    phase = "saving"
    message = ""
    retryable = false
    emit()
    let result: WikiAutosaveResult
    try {
      result = await options.save({
        blocks: snapshotBlocks,
        expectedVersion: version,
        editorSessionId: sessionId,
        editSeq: snapshotSeq,
      })
    } catch (error) {
      result = classifyWikiAutosaveError(error, isOnline())
    }
    if (result.ok) {
      version = result.contentVersion
      revisionId = result.revisionId
      lastSavedJson = json
      attempt = 0
      const latestJson = JSON.stringify(latestBlocks)
      if (latestJson !== json) {
        dirty = true
        rerun = true
        emit()
        return "ok"
      }
      dirty = false
      phase = "saved"
      savedAt = now()
      message = ""
      retryable = false
      emit()
      return "ok"
    }
    if (!result.retryable) {
      stopped = true
      phase = result.code === "conflict" ? "conflict" : "failed"
      message = result.message
      retryable = false
      emit()
      return "stop"
    }
    scheduleRetry(result.code === "offline" ? "offline" : "retrying")
    return "retry"
  }

  function kick(): Promise<void> {
    if (stopped) return Promise.resolve()
    if (running) {
      rerun = true
      return running
    }
    running = (async () => {
      try {
        while (!stopped) {
          rerun = false
          const outcome = await performOnce()
          if (stopped) break
          if (outcome === "stop" || outcome === "retry") break
          if (!rerun) break
        }
      } finally {
        const follow = rerun && !stopped
        running = null
        if (follow) {
          await kick()
        } else {
          // The save emit ran while `running` was still set, which keeps the
          // navigation warning up after a successful save. Emit once it is clear.
          emit()
        }
      }
    })()
    return running
  }

  return {
    getSnapshot: snapshot,
    subscribe(listener: (next: WikiAutosaveSnapshot) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    noteChange(blocks: unknown) {
      editSeq += 1
      latestBlocks = blocks
      const json = JSON.stringify(blocks)
      if (json === lastSavedJson) {
        dirty = false
        cancelIdle()
        if (!running && !stopped && phase !== "conflict" && phase !== "failed") {
          cancelRetry()
          attempt = 0
          phase = "saved"
          message = ""
          retryable = false
        }
        emit()
        return
      }
      dirty = true
      if (stopped) {
        emit()
        return
      }
      phase = "saving"
      message = ""
      retryable = false
      armIdle()
      emit()
    },
    acceptServer(nextVersion: number, blocks: unknown) {
      cancelIdle()
      cancelRetry()
      stopped = false
      attempt = 0
      version = nextVersion
      revisionId = null
      latestBlocks = blocks
      lastSavedJson = JSON.stringify(blocks)
      dirty = false
      rerun = false
      phase = "saved"
      savedAt = null
      message = ""
      retryable = false
      emit()
    },
    adoptBaseline(blocks: unknown) {
      latestBlocks = blocks
      lastSavedJson = JSON.stringify(blocks)
      dirty = false
      cancelIdle()
      if (!running && !stopped && phase !== "retrying" && phase !== "offline") {
        phase = "saved"
        message = ""
        retryable = false
      }
      emit()
    },
    async flush(): Promise<WikiAutosaveFlushResult> {
      cancelIdle()
      cancelRetry()
      if (stopped) return "blocked"
      if (!dirty && !running) return "clean"
      await kick()
      if (
        stopped ||
        phase === "retrying" ||
        phase === "offline" ||
        phase === "failed" ||
        phase === "conflict"
      ) {
        return "blocked"
      }
      return "saved"
    },
    onOnline() {
      if (stopped) return
      if (phase !== "offline" && phase !== "retrying") return
      cancelRetry()
      attempt = 0
      void kick()
    },
    setSessionId(next: string) {
      sessionId = next
    },
    isInFlight() {
      return running !== null
    },
    getSaveInput(): WikiAutosaveSaveInput | null {
      if (!dirty && running === null && phase !== "retrying" && phase !== "offline") {
        return null
      }
      return {
        blocks: latestBlocks,
        expectedVersion: version,
        editorSessionId: sessionId,
        editSeq,
      }
    },
    /** Strict Mode runs effect cleanup and then setup again on the same object. */
    revive() {
      stopped = false
    },
    destroy() {
      stopped = true
      cancelIdle()
      cancelRetry()
      onChange = undefined
      listeners.clear()
    },
  }
}
