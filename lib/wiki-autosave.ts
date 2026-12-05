export const WIKI_AUTOSAVE_IDLE_MS = 1600
export const WIKI_AUTOSAVE_MAX_BYTES = 33_554_432
export const WIKI_AUTOSAVE_REQUEST_MAX_BYTES = WIKI_AUTOSAVE_MAX_BYTES + 65_536
export const WIKI_REINDEX_REQUEST_MAX_BYTES = 4_096
export const WIKI_AUTOSAVE_BACKOFF_CAP_MS = 30_000
export const WIKI_AUTOSAVE_SAVED_RECENTLY_MS = 5000
export const WIKI_REINDEX_THROTTLE_MS = 5 * 60 * 1000
export const WIKI_AUTOSAVE_KEEPALIVE_BYTES = 60_000

const NIL_EDITOR_SESSION = "00000000-0000-4000-8000-000000000000"
const editorSessions = new Map<string, string>()

/** One id per page per tab. Editor Mode off starts a new one. Tabs do not share it. */
export function wikiEditorSessionId(nodeId: string, editing: boolean) {
  if (!editing) {
    editorSessions.delete(nodeId)
    return NIL_EDITOR_SESSION
  }
  const current = editorSessions.get(nodeId)
  if (current) return current
  const id = crypto.randomUUID()
  editorSessions.set(nodeId, id)
  return id
}

export function resetWikiEditorSessionsForTests() {
  editorSessions.clear()
}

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
  // A deploy changes Server Action ids. That response is not a transient
  // outage, so retrying it forever never saves. The editor posts to the
  // stable route; this covers any caller still on the action.
  if (
    lower.includes("failed to find server action") ||
    lower.includes("was not found on the server") ||
    lower.includes("unexpected response was received")
  ) {
    return {
      ...wikiAutosaveFailure("invalid"),
      retryable: false,
      message: "Reload the page to keep saving.",
    }
  }
  if (lower.includes("body exceeded") || lower.includes("too large")) {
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

export function wikiEditSeq(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return null
  }
  return value
}

export async function readBoundedRequestJson(request: Request, maxBytes: number) {
  const declared = Number(request.headers.get("content-length") ?? "")
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false as const, reason: "too_large" as const }
  }
  const text = await request.text()
  if (new TextEncoder().encode(text).length > maxBytes) {
    return { ok: false as const, reason: "too_large" as const }
  }
  if (!text) return { ok: false as const, reason: "invalid" as const }
  try {
    return { ok: true as const, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false as const, reason: "invalid" as const }
  }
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

/** Browser check for the autosave and session-reindex routes. */
export function wikiMutationOriginAllowed(request: Request) {
  const contentType = request.headers.get("content-type") ?? ""
  if (!contentType.toLowerCase().includes("application/json")) return false
  const site = (request.headers.get("sec-fetch-site") ?? "").toLowerCase()
  if (site === "same-origin" || site === "none") return true
  const origin = request.headers.get("origin")
  if (!origin) return false
  let originValue: URL
  try {
    originValue = new URL(origin)
  } catch {
    return false
  }
  // `next start` rewrites request.url to http://localhost even when the
  // socket and Host header are 127.0.0.1. Trust the Host the client used.
  const host = (request.headers.get("host") ?? "").toLowerCase()
  if (host && originValue.host.toLowerCase() === host) return true
  try {
    return originValue.origin === new URL(request.url).origin
  } catch {
    return false
  }
}

export async function postWikiAutosave(body: unknown): Promise<WikiAutosaveResult> {
  const online = typeof navigator === "undefined" ? true : navigator.onLine
  let response: Response
  try {
    response = await fetch("/api/wiki/autosave", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
    })
  } catch (error) {
    return classifyWikiAutosaveError(error, online)
  }
  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (payload && typeof payload === "object" && "ok" in payload) {
    return payload as WikiAutosaveResult
  }
  if (response.status === 413) return wikiAutosaveFailure("too_large")
  if (response.status === 401 || response.status === 403) {
    return wikiAutosaveFailure("forbidden")
  }
  if (response.status === 409) return wikiAutosaveFailure("conflict")
  if (response.status === 400) return wikiAutosaveFailure("invalid")
  return wikiAutosaveFailure(online ? "unavailable" : "offline")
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
