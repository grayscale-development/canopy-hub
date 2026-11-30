import { buildWikiBreadcrumbs, type WikiNodeRow } from "@/lib/wiki"
import { resolveNumericWikiPath } from "@/lib/wiki-paths"
import {
  isAllowedWikiMoveUrl,
  WIKI_MOVE_REASONS,
  WIKI_MOVE_SOURCES,
  type WikiMoveReason,
  type WikiMoveSource,
} from "@/lib/wiki-move"

export const WIKI_MOVE_RECENT_MS = 7 * 24 * 60 * 60 * 1000
export const WIKI_MOVE_TIME_ZONE = "America/Phoenix"
export const WIKI_MOVE_UNASSIGNED = "unassigned"

export const WIKI_MOVE_SOURCE_FILTERS = ["all", ...WIKI_MOVE_SOURCES] as const
export const WIKI_MOVE_STATUS_FILTERS = [
  "todo",
  "done",
  "recent",
  "all",
] as const

export type WikiMoveSourceFilter = (typeof WIKI_MOVE_SOURCE_FILTERS)[number]
export type WikiMoveStatusFilter = (typeof WIKI_MOVE_STATUS_FILTERS)[number]

export type WikiMoveFilters = {
  dept: string
  source: WikiMoveSourceFilter
  status: WikiMoveStatusFilter
  q: string
}

export type WikiMoveDepartmentOption = {
  id: string
  title: string
  sortOrder: number
}

export type WikiMoveItemStatus = "todo" | "moved" | "not_needed"
export type WikiMoveUnreadable = "no_access" | "not_crawled"

export type WikiMoveItemView = {
  id: string
  source: WikiMoveSource
  title: string
  url: string
  itemType: string
  folderPath: string | null
  oldPages: string[]
  unreadable: WikiMoveUnreadable | null
  note: string | null
  departmentId: string | null
  departmentTitle: string | null
  status: WikiMoveItemStatus
  hubNodeId: string | null
  reason: WikiMoveReason | null
  decisionNote: string | null
  decidedBy: string | null
  decidedAt: string | null
  version: number
  needsRecheck: boolean
  missingFromCrawl: boolean
}

export type WikiMoveReassignment = {
  eventId: string
  itemId: string
  fromTitle: string | null
  toDepartmentId: string | null
  createdAt: string
}

export type WikiMoveProgress = {
  total: number
  done: number
  moved: number
  notNeeded: number
  unreadable: number
}

const TYPE_CODES: Record<string, string> = {
  gdrive_file: "File",
  gdoc: "Doc",
  gsheet: "Sheet",
  gslide: "Slides",
  gform: "Form",
  canva: "Canva",
  video: "Video",
  folder: "Folder",
  pdf: "PDF",
}

const PASTE_ERROR = "Paste a Hub wiki link."

export function wikiMoveExternalHref(url: string): string | null {
  return isAllowedWikiMoveUrl(url) ? url : null
}

export function wikiMoveTypeLabel(itemType: string): string {
  const trimmed = itemType.trim()
  const prefixed = trimmed.match(/^folder file:\s*(.+)$/i)
  if (prefixed) return prefixed[1].trim() || "File"
  return TYPE_CODES[trimmed.toLowerCase()] ?? (trimmed || "File")
}

export function wikiMoveMetaLine(
  item: Pick<WikiMoveItemView, "itemType" | "folderPath" | "unreadable">
): string {
  if (item.unreadable) {
    const access = item.unreadable === "no_access" ? "No access" : "Not crawled"
    const parts = ["Size unknown", access]
    if (item.folderPath) parts.push(item.folderPath)
    return parts.join(" · ")
  }
  const parts = [wikiMoveTypeLabel(item.itemType)]
  if (item.folderPath) parts.push(item.folderPath)
  return parts.join(" · ")
}

export function wikiMoveReasonLabel(reason: string | null): string {
  return WIKI_MOVE_REASONS.find((entry) => entry.code === reason)?.label ?? ""
}

export function wikiMoveSourceTag(source: WikiMoveSource): string | null {
  if (source === "canva_marketing") return "Canva"
  if (source === "reverse_wiki") return "Reverse"
  return null
}

export function parseWikiMoveFilters(
  params: { get(name: string): string | null },
  options: { departmentIds: readonly string[]; defaultDepartmentId?: string }
): WikiMoveFilters {
  const fallback = options.defaultDepartmentId ?? WIKI_MOVE_UNASSIGNED
  const deptRaw = params.get("dept")?.trim() ?? ""
  const dept =
    deptRaw === WIKI_MOVE_UNASSIGNED || options.departmentIds.includes(deptRaw)
      ? deptRaw
      : fallback
  const sourceRaw = params.get("source")?.trim() ?? ""
  const source = (WIKI_MOVE_SOURCE_FILTERS as readonly string[]).includes(
    sourceRaw
  )
    ? (sourceRaw as WikiMoveSourceFilter)
    : "all"
  const statusRaw = params.get("status")?.trim() ?? ""
  const status = (WIKI_MOVE_STATUS_FILTERS as readonly string[]).includes(
    statusRaw
  )
    ? (statusRaw as WikiMoveStatusFilter)
    : "todo"
  const q = (params.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, 200)
  return { dept, source, status, q }
}

export function wikiMoveSearchHref(filters: WikiMoveFilters): string {
  const params = new URLSearchParams()
  params.set("dept", filters.dept)
  if (filters.source !== "all") params.set("source", filters.source)
  if (filters.status !== "todo") params.set("status", filters.status)
  if (filters.q) params.set("q", filters.q)
  return `/wiki/move?${params.toString()}`
}

export function wikiMoveDepartmentFilterOptions(
  items: readonly Pick<WikiMoveItemView, "departmentId">[],
  departments: readonly { id: string; title: string }[],
  currentDept: string
): { id: string; title: string }[] {
  const used = new Set<string>()
  let unassigned = false
  for (const item of items) {
    if (item.departmentId === null) unassigned = true
    else used.add(item.departmentId)
  }
  const options: { id: string; title: string }[] = []
  if (unassigned || currentDept === WIKI_MOVE_UNASSIGNED) {
    options.push({ id: WIKI_MOVE_UNASSIGNED, title: "Unassigned" })
  }
  for (const department of departments) {
    if (used.has(department.id) || department.id === currentDept) {
      options.push({ id: department.id, title: department.title })
    }
  }
  return options
}

export function defaultWikiMoveDepartment(
  items: readonly Pick<WikiMoveItemView, "departmentId">[],
  departments: readonly { id: string }[]
): string {
  if (items.some((item) => item.departmentId === null)) {
    return WIKI_MOVE_UNASSIGNED
  }
  for (const department of departments) {
    if (items.some((item) => item.departmentId === department.id)) {
      return department.id
    }
  }
  return WIKI_MOVE_UNASSIGNED
}

export function wikiMoveTrackerSignature(
  items: readonly Pick<
    WikiMoveItemView,
    | "id"
    | "version"
    | "status"
    | "departmentId"
    | "needsRecheck"
    | "missingFromCrawl"
    | "title"
    | "url"
  >[],
  events: readonly Pick<
    WikiMoveReassignment,
    "eventId" | "itemId" | "createdAt"
  >[]
): string {
  let hash = (items.length * 33 + events.length) | 0
  const mix = (value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      hash = (hash * 33 + value.charCodeAt(index)) | 0
    }
  }
  for (const item of items) {
    mix(item.id)
    hash = (hash * 33 + item.version) | 0
    mix(item.status)
    mix(item.departmentId ?? "")
    hash =
      (hash + (item.needsRecheck ? 17 : 0) + (item.missingFromCrawl ? 31 : 0)) |
      0
    mix(item.title)
    mix(item.url)
  }
  for (const event of events) {
    mix(event.eventId)
    mix(event.itemId)
    mix(event.createdAt)
  }
  return String(hash)
}

export function wikiMoveDepartmentLabel(
  dept: string,
  departments: readonly { id: string; title: string }[]
): string {
  if (dept === WIKI_MOVE_UNASSIGNED) return "Unassigned"
  return (
    departments.find((department) => department.id === dept)?.title ??
    "Unassigned"
  )
}

function matchesDepartment(item: WikiMoveItemView, dept: string) {
  if (dept === WIKI_MOVE_UNASSIGNED) return item.departmentId === null
  return item.departmentId === dept
}

function matchesSource(item: WikiMoveItemView, source: WikiMoveSourceFilter) {
  return source === "all" || item.source === source
}

export function latestMoveIn(
  events: readonly WikiMoveReassignment[],
  item: Pick<WikiMoveItemView, "id" | "departmentId">
): WikiMoveReassignment | null {
  let best: WikiMoveReassignment | null = null
  for (const event of events) {
    if (event.itemId !== item.id) continue
    if ((event.toDepartmentId ?? null) !== (item.departmentId ?? null)) continue
    if (
      !best ||
      event.createdAt > best.createdAt ||
      (event.createdAt === best.createdAt && event.eventId > best.eventId)
    ) {
      best = event
    }
  }
  return best
}

export function isRecentlyMovedIn(iso: string, now = Date.now()): boolean {
  const at = new Date(iso).getTime()
  if (Number.isNaN(at)) return false
  return at <= now + 60_000 && now - at <= WIKI_MOVE_RECENT_MS
}

export function wikiMoveItemVisible(
  item: WikiMoveItemView,
  filters: WikiMoveFilters,
  movedIn: WikiMoveReassignment | null,
  now = Date.now()
): boolean {
  if (!matchesDepartment(item, filters.dept)) return false
  if (!matchesSource(item, filters.source)) return false
  if (
    filters.q &&
    !item.title.toLocaleLowerCase().includes(filters.q.toLocaleLowerCase())
  ) {
    return false
  }
  if (filters.status === "all") return true
  if (filters.status === "recent") {
    return movedIn ? isRecentlyMovedIn(movedIn.createdAt, now) : false
  }
  if (filters.status === "done") return item.status !== "todo"
  return item.status === "todo" || item.needsRecheck || item.missingFromCrawl
}

export function wikiMoveProgressFor(
  items: readonly WikiMoveItemView[],
  filters: Pick<WikiMoveFilters, "dept" | "source">
): WikiMoveProgress {
  let moved = 0
  let notNeeded = 0
  let unreadable = 0
  let total = 0
  for (const item of items) {
    if (!matchesDepartment(item, filters.dept)) continue
    if (!matchesSource(item, filters.source)) continue
    if (item.unreadable) {
      unreadable += 1
      continue
    }
    total += 1
    if (item.status === "moved") moved += 1
    else if (item.status === "not_needed") notNeeded += 1
  }
  return { total, done: moved + notNeeded, moved, notNeeded, unreadable }
}

export function formatWikiMoveProgress(progress: WikiMoveProgress): string {
  return `${progress.done} of ${progress.total} items done · ${progress.moved} moved · ${progress.notNeeded} not needed`
}

export function formatUnreadableProgressNote(count: number): string | null {
  if (count <= 0) return null
  const folders = count === 1 ? "folder" : "folders"
  const verb = count === 1 ? "is" : "are"
  return `${count} ${folders} with an unknown size ${verb} not included in this count. They stay in the list until they are decided.`
}

export function formatWikiMoveDate(
  iso: string,
  timeZone = WIKI_MOVE_TIME_ZONE
): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    timeZone,
  }).format(date)
}

export function formatWikiMoveStamp(
  iso: string,
  timeZone = WIKI_MOVE_TIME_ZONE
): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ""
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone,
  }).format(date)
}

export function wikiMoveCsvFilename(
  departmentLabel: string,
  date = new Date(),
  timeZone = WIKI_MOVE_TIME_ZONE
): string {
  const slug =
    departmentLabel
      .toLocaleLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "department"
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  }).formatToParts(date)
  const year = parts.find((part) => part.type === "year")?.value ?? "0000"
  const month = parts.find((part) => part.type === "month")?.value ?? "01"
  const day = parts.find((part) => part.type === "day")?.value ?? "01"
  return `wiki-move-${slug}-${year}-${month}-${day}.csv`
}

export const WIKI_MOVE_CSV_HEADERS = [
  "item",
  "url",
  "department",
  "status",
  "reason",
  "note",
  "Hub page",
  "decided by",
  "decided at",
  "team changes",
] as const

/**
 * Prefix formula triggers, then quote cells that contain CSV special characters.
 * A trigger after leading whitespace is still a formula in Sheets and Excel.
 */
export function escapeCsvCell(value: string): string {
  let cell = value ?? ""
  if (/^[=+\-@\t\r]/.test(cell) || /^\s+[=+\-@]/.test(cell)) {
    cell = `'${cell}`
  }
  if (/[",\n\r]/.test(cell)) cell = `"${cell.replace(/"/g, '""')}"`
  return cell
}

export function buildWikiMoveCsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((row) => row.map((cell) => escapeCsvCell(cell)).join(","))
    .join("\r\n")
}

export function wikiMoveCsvDocument(
  items: readonly WikiMoveItemView[],
  events: readonly WikiMoveReassignment[],
  options: {
    departments: readonly { id: string; title: string }[]
    names: Readonly<Record<string, string>>
    hubPages: Readonly<Record<string, string>>
  }
): string {
  const body = items.map((item) => {
    const department =
      item.departmentId === null
        ? item.departmentTitle
          ? `Unassigned (was ${item.departmentTitle})`
          : "Unassigned"
        : (options.departments.find((entry) => entry.id === item.departmentId)
            ?.title ??
          item.departmentTitle ??
          "Unassigned")
    const status =
      item.status === "moved"
        ? "Moved"
        : item.status === "not_needed"
          ? "Not needed"
          : "To do"
    const movedIn = latestMoveIn(events, item)
    const teamChanges = movedIn
      ? `Moved from ${movedIn.fromTitle || "Unassigned"} on ${formatWikiMoveStamp(movedIn.createdAt)}`
      : ""
    return [
      item.title,
      item.url,
      department,
      status,
      wikiMoveReasonLabel(item.reason),
      item.decisionNote ?? "",
      item.hubNodeId ? (options.hubPages[item.hubNodeId] ?? "") : "",
      item.decidedBy ? (options.names[item.decidedBy] ?? "Unknown") : "",
      item.decidedAt ?? "",
      teamChanges,
    ]
  })
  return buildWikiMoveCsv([WIKI_MOVE_CSV_HEADERS, ...body])
}

export function groupWikiMoveItems<
  T extends { title: string; oldPages: string[] },
>(items: readonly T[]): { page: string; items: T[] }[] {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const page = item.oldPages.find((entry) => entry.trim())?.trim() || "Other"
    const list = groups.get(page)
    if (list) list.push(item)
    else groups.set(page, [item])
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([page, rows]) => ({
      page,
      items: [...rows].sort((left, right) =>
        left.title.localeCompare(right.title)
      ),
    }))
}

export function wikiMoveActionError(message: string): string {
  if (message.includes("This changed since")) {
    return "This changed since; use Change."
  }
  if (message.includes("hub_page_invalid"))
    return "That Hub page isn't available."
  if (message.includes("note_required")) return "A note is required for Other."
  if (message.includes("same_department")) return "Choose a different team."
  if (message.includes("Only To do")) {
    return "Only To do items can be sent to another team."
  }
  if (message.includes("forbidden") || message.includes("42501")) {
    return "You don't have access to do that."
  }
  if (message.includes("invalid_department")) return "Choose a department."
  if (message.includes("note_too_long")) {
    return "Notes can be at most 1,000 characters."
  }
  if (message.includes("You can only undo")) {
    return "You can only undo your own action."
  }
  return "Could not save that change. Refresh and try again."
}

export function resolvePastedHubPage(
  raw: string,
  origin: string,
  nodes: readonly WikiNodeRow[]
): { ok: true; nodeId: string } | { ok: false; error: string } {
  const text = raw.trim()
  if (!text || text.includes("\\")) return { ok: false, error: PASTE_ERROR }

  let pathname = ""
  if (text.startsWith("/")) {
    if (text.startsWith("//")) return { ok: false, error: PASTE_ERROR }
    pathname = text.split(/[?#]/)[0] ?? ""
  } else {
    let url: URL
    try {
      url = new URL(text)
    } catch {
      return { ok: false, error: PASTE_ERROR }
    }
    let expected: URL
    try {
      expected = new URL(origin)
    } catch {
      return { ok: false, error: PASTE_ERROR }
    }
    if (url.origin !== expected.origin) return { ok: false, error: PASTE_ERROR }
    pathname = url.pathname
  }

  const parts = pathname.split("/").filter(Boolean)
  if (parts[0] !== "wiki" || parts.length < 2) {
    return { ok: false, error: PASTE_ERROR }
  }
  let segments: string[]
  try {
    segments = parts.slice(1).map((part) => decodeURIComponent(part))
  } catch {
    return { ok: false, error: PASTE_ERROR }
  }
  const resolved = resolveNumericWikiPath([...nodes], segments)
  if (!resolved) return { ok: false, error: "That Hub page isn't available." }

  const breadcrumbs = buildWikiBreadcrumbs([...nodes], resolved.node)
  if (!breadcrumbs.length || breadcrumbs[0]?.parent_id !== null) {
    return { ok: false, error: "That Hub page isn't available." }
  }
  if (breadcrumbs.some((node) => node.status === "archived")) {
    return { ok: false, error: "That page is archived." }
  }
  if (resolved.node.type !== "page") {
    return { ok: false, error: "Choose a page, not a folder." }
  }
  return { ok: true, nodeId: resolved.node.id }
}
