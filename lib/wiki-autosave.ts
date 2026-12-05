export const WIKI_AUTOSAVE_IDLE_MS = 1600
export const WIKI_AUTOSAVE_MAX_BYTES = 33_554_432
export const WIKI_AUTOSAVE_BACKOFF_CAP_MS = 30_000
export const WIKI_AUTOSAVE_SAVED_RECENTLY_MS = 5000
export const WIKI_REINDEX_THROTTLE_MS = 5 * 60 * 1000
export const WIKI_AUTOSAVE_KEEPALIVE_BYTES = 60_000

export type WikiAutosaveCode =
  | "forbidden"
  | "not_found"
  | "conflict"
  | "invalid"
  | "too_large"
  | "unavailable"
  | "offline"

export type WikiAutosaveSuccess = {
  ok: true
  contentVersion: number
  revisionId: string
  coalesced: boolean
}

export type WikiAutosaveFailure = {
  ok: false
  code: WikiAutosaveCode
  retryable: boolean
  message: string
  contentVersion?: number
  revisionId?: string | null
}

export type WikiAutosaveResult = WikiAutosaveSuccess | WikiAutosaveFailure

export type WikiAutosavePhase =
  | "saved"
  | "saving"
  | "offline"
  | "retrying"
  | "failed"
  | "conflict"

export type WikiReindexReason = "interval" | "session_end" | "safety_net"

export type WikiReindexDecision = "current" | "throttled" | "index"

const RETRYABLE_CODES = new Set<WikiAutosaveCode>(["unavailable", "offline"])

export function wikiAutosaveMessage(code: WikiAutosaveCode) {
  switch (code) {
    case "forbidden":
      return "You do not have permission to edit this page."
    case "not_found":
    case "invalid":
      return "This page could not be saved."
    case "conflict":
      return "Someone else changed this page. Your changes are still in the editor."
    case "too_large":
      return "This page is too large to save."
    case "offline":
      return "Offline – retrying"
    case "unavailable":
      return "Save failed – retrying"
  }
}

export function wikiAutosaveFailure(
  code: WikiAutosaveCode,
  extra?: { contentVersion?: number; revisionId?: string | null }
): WikiAutosaveFailure {
  return {
    ok: false,
    code,
    retryable: RETRYABLE_CODES.has(code),
    message: wikiAutosaveMessage(code),
    ...extra,
  }
}

export function wikiAutosaveBackoffMs(
  attempt: number,
  random: () => number = Math.random
) {
  const exponent = Math.max(0, Math.floor(attempt))
  const base = Math.min(WIKI_AUTOSAVE_BACKOFF_CAP_MS, 1000 * 2 ** exponent)
  const jitter = base * 0.2 * (random() * 2 - 1)
  return Math.max(0, Math.round(base + jitter))
}

export function classifyWikiAutosaveError(
  error: unknown,
  online = true
): WikiAutosaveFailure {
  if (!online) return wikiAutosaveFailure("offline")
  const message = error instanceof Error ? error.message : String(error ?? "")
  const lower = message.toLowerCase()
  if (
    lower.includes("413") ||
    lower.includes("body exceeded") ||
    lower.includes("too large") ||
    lower.includes("payload")
  ) {
    return wikiAutosaveFailure("too_large")
  }
  if (
    lower.includes("permission") ||
    lower.includes("forbidden") ||
    lower.includes("not authorized")
  ) {
    return wikiAutosaveFailure("forbidden")
  }
  return wikiAutosaveFailure("unavailable")
}

export function wikiAutosaveLabel(
  phase: WikiAutosavePhase,
  savedRecently: boolean,
  message = ""
) {
  if (phase === "saving") return "Saving…"
  if (phase === "offline") return "Offline – retrying"
  if (phase === "retrying") return "Save failed – retrying"
  if (phase === "conflict") return "Someone else changed this page"
  if (phase === "failed") {
    return message || "Save failed. Your changes are still in the editor."
  }
  if (savedRecently) return "Saved · just now"
  return "Saved"
}

export function wikiReindexDecision(input: {
  reason: WikiReindexReason
  contentVersion: number
  indexedContentVersion: number | null
  knowledgeIndexedAt: string | null
  now: number
}): WikiReindexDecision {
  if (input.indexedContentVersion === input.contentVersion) return "current"
  if (input.reason === "interval" && input.knowledgeIndexedAt) {
    const indexedAt = Date.parse(input.knowledgeIndexedAt)
    if (
      Number.isFinite(indexedAt) &&
      input.now - indexedAt < WIKI_REINDEX_THROTTLE_MS
    ) {
      return "throttled"
    }
  }
  return "index"
}

export async function applyWikiReindex(input: {
  reason: WikiReindexReason
  contentVersion: number
  indexedContentVersion: number | null
  knowledgeIndexedAt: string | null
  now: number
  index: () => Promise<void>
  stamp: (version: number) => Promise<void>
}) {
  const decision = wikiReindexDecision(input)
  if (decision !== "index") return decision
  await input.index()
  await input.stamp(input.contentVersion)
  return "indexed" as const
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value)
}

export function isAppNavigationClick(event: {
  defaultPrevented: boolean
  button: number
  metaKey: boolean
  altKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  target: EventTarget | null
}): string | null {
  if (event.defaultPrevented || event.button !== 0) return null
  if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) {
    return null
  }
  const target = event.target
  if (!(target instanceof Element)) return null
  const anchor = target.closest("a")
  if (!(anchor instanceof HTMLAnchorElement)) return null
  if (anchor.target && anchor.target !== "_self") return null
  if (anchor.hasAttribute("download")) return null
  const raw = anchor.getAttribute("href")
  if (!raw || raw.startsWith("mailto:") || raw.startsWith("tel:")) return null
  let url: URL
  try {
    url = new URL(anchor.href, window.location.href)
  } catch {
    return null
  }
  if (url.origin !== window.location.origin) return null
  const current = new URL(window.location.href)
  if (url.pathname === current.pathname && url.search === current.search) {
    return null
  }
  return `${url.pathname}${url.search}${url.hash}`
}

export async function copyWikiAutosaveText(text: string) {
  const clipboard = navigator.clipboard
  if (
    clipboard &&
    typeof clipboard.write === "function" &&
    typeof ClipboardItem !== "undefined"
  ) {
    try {
      await clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([text], { type: "text/plain" }),
          "text/markdown": new Blob([text], { type: "text/markdown" }),
        }),
      ])
      return
    } catch {
      // Some browsers reject text/markdown. Plain text still copies the draft.
    }
  }
  if (!clipboard?.writeText) {
    throw new Error("Clipboard is unavailable")
  }
  await clipboard.writeText(text)
}

export function postWikiAutosaveJson(url: string, body: string, keepalive: boolean) {
  try {
    if (
      keepalive &&
      typeof navigator !== "undefined" &&
      typeof navigator.sendBeacon === "function"
    ) {
      const blob = new Blob([body], { type: "application/json" })
      if (navigator.sendBeacon(url, blob)) return
    }
  } catch {
    // Beacon can throw when the payload is rejected. Fall through to fetch.
  }
  try {
    void fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      keepalive,
    }).catch(() => undefined)
  } catch {
    // The page is going away, or this runtime has no fetch.
  }
}
