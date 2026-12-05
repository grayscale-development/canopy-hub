import { describe, expect, it, vi } from "vitest"

import { createWikiAutosaveController } from "@/lib/wiki-autosave-controller"
import {
  wikiAutosaveBackoffMs,
  wikiAutosaveFailure,
  type WikiAutosaveResult,
} from "@/lib/wiki-autosave"

const SESSION = "44444444-4444-4444-8444-444444444444"

function clock() {
  let now = 0
  const timers: { at: number; fn: () => void; cancelled: boolean }[] = []
  return {
    now: () => now,
    schedule(ms: number, fn: () => void) {
      const timer = { at: now + ms, fn, cancelled: false }
      timers.push(timer)
      return {
        cancel() {
          timer.cancelled = true
        },
      }
    },
    async advance(ms: number) {
      const target = now + ms
      for (;;) {
        const next = timers
          .filter((timer) => !timer.cancelled && timer.at <= target)
          .sort((left, right) => left.at - right.at)[0]
        if (!next) break
        now = next.at
        next.cancelled = true
        next.fn()
        await settle()
      }
      now = target
    },
  }
}

async function settle() {
  for (let i = 0; i < 40; i += 1) await Promise.resolve()
}

function success(version: number): WikiAutosaveResult {
  return {
    ok: true,
    contentVersion: version,
    revisionId: `rev-${version}`,
    coalesced: version > 1,
  }
}

function controller(options: {
  save: (input: {
    blocks: unknown
    expectedVersion: number
    editorSessionId: string
    editSeq: number
  }) => Promise<WikiAutosaveResult>
  time: ReturnType<typeof clock>
  online?: () => boolean
}) {
  return createWikiAutosaveController({
    initialVersion: 0,
    editorSessionId: SESSION,
    save: options.save,
    schedule: options.time.schedule,
    now: options.time.now,
    random: () => 0.5,
    isOnline: options.online ?? (() => true),
  })
}

describe("wiki autosave backoff", () => {
  it("uses 1s, 2s, 4s before jitter and caps the base at 30s", () => {
    expect(wikiAutosaveBackoffMs(0, () => 0.5)).toBe(1000)
    expect(wikiAutosaveBackoffMs(1, () => 0.5)).toBe(2000)
    expect(wikiAutosaveBackoffMs(2, () => 0.5)).toBe(4000)
    expect(wikiAutosaveBackoffMs(5, () => 0.5)).toBe(30000)
    expect(wikiAutosaveBackoffMs(0, () => 0)).toBe(800)
    expect(wikiAutosaveBackoffMs(0, () => 1)).toBe(1200)
    expect(wikiAutosaveBackoffMs(5, () => 0)).toBe(24000)
    expect(wikiAutosaveBackoffMs(5, () => 1)).toBe(36000)
  })
})

describe("wiki autosave controller", () => {
  it("waits 1.6s, collapses a burst, and flushes on demand", async () => {
    const time = clock()
    const save = vi.fn<
      (input: {
        blocks: unknown
        expectedVersion: number
        editorSessionId: string
      }) => Promise<WikiAutosaveResult>
    >(async () => success(1))
    const autosave = controller({ save, time })
    autosave.noteChange([{ text: "a" }])
    autosave.noteChange([{ text: "b" }])
    autosave.noteChange([{ text: "c" }])
    expect(autosave.getSnapshot().shouldWarn).toBe(true)
    await time.advance(1599)
    expect(save).not.toHaveBeenCalled()
    await time.advance(1)
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0]?.[0]?.blocks).toEqual([{ text: "c" }])
    expect(autosave.getSnapshot().phase).toBe("saved")
    expect(autosave.getSnapshot().shouldWarn).toBe(false)

    const second = vi.fn(async () => success(2))
    const blur = controller({ save: second, time: clock() })
    blur.noteChange([{ text: "blur" }])
    await blur.flush()
    expect(second).toHaveBeenCalledTimes(1)
    await blur["flush"]()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it("keeps one save in flight and then writes the latest body", async () => {
    const time = clock()
    let resolveFirst: (result: WikiAutosaveResult) => void = () => undefined
    const save = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<WikiAutosaveResult>((resolve) => {
            resolveFirst = resolve
          })
      )
      .mockResolvedValueOnce(success(2))
    const autosave = controller({ save, time })
    autosave.noteChange([{ text: "first" }])
    await time.advance(1600)
    expect(save).toHaveBeenCalledTimes(1)
    autosave.noteChange([{ text: "second" }])
    resolveFirst(success(1))
    await settle()
    expect(save).toHaveBeenCalledTimes(2)
    expect(save.mock.calls[1]?.[0].blocks).toEqual([{ text: "second" }])
    expect(save.mock.calls[1]?.[0].expectedVersion).toBe(1)
  })

  it("backs off after a failure and resumes on online", async () => {
    const time = clock()
    const save = vi
      .fn()
      .mockResolvedValueOnce(wikiAutosaveFailure("unavailable"))
      .mockResolvedValueOnce(success(1))
    const autosave = controller({ save, time })
    autosave.noteChange([{ text: "draft" }])
    await time.advance(1600)
    expect(save).toHaveBeenCalledTimes(1)
    expect(autosave.getSnapshot().phase).toBe("retrying")
    await time.advance(999)
    expect(save).toHaveBeenCalledTimes(1)
    await time.advance(1)
    expect(save).toHaveBeenCalledTimes(2)
    expect(autosave.getSnapshot().phase).toBe("saved")

    let online = false
    const resume = vi.fn(async () => success(1))
    const offline = controller({
      save: resume,
      time: clock(),
      online: () => online,
    })
    offline.noteChange([{ text: "offline" }])
    const offlineClock = clock()
    const held = createWikiAutosaveController({
      initialVersion: 0,
      editorSessionId: SESSION,
      save: resume,
      schedule: offlineClock.schedule,
      now: offlineClock.now,
      random: () => 0.5,
      isOnline: () => online,
    })
    held.noteChange([{ text: "offline" }])
    await offlineClock.advance(1600)
    expect(resume).not.toHaveBeenCalled()
    expect(held.getSnapshot().phase).toBe("offline")
    online = true
    held.onOnline()
    await settle()
    expect(resume).toHaveBeenCalledTimes(1)
  })

  it("stops on non-retryable errors and conflicts", async () => {
    const time = clock()
    const save = vi.fn(async () => {
      throw new Error("Body exceeded 1 MB limit.")
    })
    const autosave = controller({ save, time })
    autosave.noteChange([{ text: "big" }])
    await time.advance(1600)
    expect(save).toHaveBeenCalledTimes(1)
    expect(autosave.getSnapshot().phase).toBe("failed")
    expect(autosave.getSnapshot().message).toBe("This page is too large to save.")
    autosave.noteChange([{ text: "still big" }])
    await time.advance(60_000)
    expect(save).toHaveBeenCalledTimes(1)
    expect(await autosave.flush()).toBe("blocked")

    const conflictSave = vi.fn(async () =>
      wikiAutosaveFailure("conflict", { contentVersion: 9, revisionId: "other" })
    )
    const conflict = controller({ save: conflictSave, time: clock() })
    conflict.noteChange([{ text: "mine" }])
    await conflict.flush()
    expect(conflict.getSnapshot().phase).toBe("conflict")
    expect(conflict.getSnapshot().shouldWarn).toBe(true)
    conflict.noteChange([{ text: "still mine" }])
    const conflictClock = clock()
    const conflictHeld = createWikiAutosaveController({
      initialVersion: 0,
      editorSessionId: SESSION,
      save: conflictSave,
      schedule: conflictClock.schedule,
      now: conflictClock.now,
      random: () => 0.5,
    })
    conflictHeld.noteChange([{ text: "mine" }])
    await conflictHeld.flush()
    conflictHeld.noteChange([{ text: "more" }])
    await conflictClock.advance(60_000)
    expect(conflictSave).toHaveBeenCalledTimes(2)
  })

  it("sends an increasing edit sequence and clears a retry after undo", async () => {
    const time = clock()
    const save = vi.fn(async () => wikiAutosaveFailure("unavailable"))
    const autosave = controller({ save, time })
    autosave.noteChange([{ text: "one" }])
    autosave.noteChange([{ text: "two" }])
    await time.advance(1600)
    expect(save).toHaveBeenCalledTimes(1)
    const first = save.mock.calls[0] as unknown as [{ editSeq: number }] | undefined
    expect(first?.[0].editSeq).toBe(2)
    expect(autosave.getSnapshot().phase).toBe("retrying")
    autosave.adoptBaseline([{ text: "two" }])
    autosave.noteChange([{ text: "two" }])
    expect(autosave.getSnapshot().phase).toBe("saved")
    expect(autosave.getSnapshot().shouldWarn).toBe(false)
    await time.advance(30_000)
    expect(save).toHaveBeenCalledTimes(1)
  })

  it("revives after destroy so a strict-mode remount can save", async () => {
    const time = clock()
    const save = vi.fn(async () => ({
      ok: true as const,
      contentVersion: 1,
      revisionId: "rev",
      coalesced: false,
    }))
    const autosave = controller({ save, time })
    autosave.destroy()
    autosave.revive()
    autosave.noteChange([{ text: "after" }])
    await time.advance(1600)
    expect(save).toHaveBeenCalledTimes(1)
    expect(autosave.getSnapshot().phase).toBe("saved")
  })
})
