import {
  fetchArchivedWikiNodes,
  type SupabaseWikiClient,
  type WikiNodeRow,
} from "@/lib/wiki"
import type { WikiMoveReason, WikiMoveSource } from "@/lib/wiki-move"
import {
  defaultWikiMoveDepartment,
  parseWikiMoveFilters,
  WIKI_MOVE_ALL_DEPARTMENTS,
  WIKI_MOVE_UNASSIGNED,
  wikiMoveTrackerSignature,
  type WikiMoveDepartmentOption,
  type WikiMoveItemView,
  type WikiMoveReassignment,
  type WikiMoveUnreadable,
} from "@/lib/wiki-move-view"

type ItemRow = {
  id: string
  source: WikiMoveSource
  title: string
  url: string
  item_type: string
  folder_path: string | null
  old_pages: string[] | null
  unreadable: WikiMoveUnreadable | null
  note: string | null
  department_id: string | null
  department_title_snapshot: string | null
  status: WikiMoveItemView["status"]
  hub_node_id: string | null
  reason: WikiMoveReason | null
  decision_note: string | null
  decided_by: string | null
  decided_at: string | null
  version: number
  needs_recheck: boolean
  missing_from_crawl: boolean
}

type EventRow = {
  id: string
  item_id: string
  from_title: string | null
  to_department_id: string | null
  created_at: string
}

type DirectoryUser = {
  user_id: string
  email: string | null
  full_name: string | null
}

async function fetchPages<T>(
  load: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
) {
  const pageSize = 1000
  const rows: T[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await load(from, from + pageSize - 1)
    if (error) throw new Error(error.message)
    const page = data ?? []
    rows.push(...page)
    if (page.length < pageSize) break
  }
  return rows
}

function toItem(row: ItemRow): WikiMoveItemView {
  return {
    id: row.id,
    source: row.source,
    title: row.title,
    url: row.url,
    itemType: row.item_type,
    folderPath: row.folder_path,
    oldPages: row.old_pages ?? [],
    unreadable: row.unreadable,
    note: row.note,
    departmentId: row.department_id,
    departmentTitle: row.department_title_snapshot,
    status: row.status,
    hubNodeId: row.hub_node_id,
    reason: row.reason,
    decisionNote: row.decision_note,
    decidedBy: row.decided_by,
    decidedAt: row.decided_at,
    version: row.version,
    needsRecheck: row.needs_recheck,
    missingFromCrawl: row.missing_from_crawl,
  }
}

const ITEM_COLUMNS =
  "id,source,title,url,item_type,folder_path,old_pages,unreadable,note,department_id,department_title_snapshot,status,hub_node_id,reason,decision_note,decided_by,decided_at,version,needs_recheck,missing_from_crawl"

const DEPARTMENT_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type WikiMoveQuery = {
  dept?: string
  source?: string
  status?: string
  q?: string
}

function itemsForFilter(supabase: SupabaseWikiClient, dept: string) {
  return fetchPages<ItemRow>((from, to) => {
    const query = supabase
      .from("wiki_move_items")
      .select(ITEM_COLUMNS)
      .order("id")
    const filtered =
      dept === WIKI_MOVE_ALL_DEPARTMENTS
        ? query
        : dept === WIKI_MOVE_UNASSIGNED
          ? query.is("department_id", null)
          : query.eq("department_id", dept)
    return filtered.range(from, to)
  })
}

function eventsForFilter(supabase: SupabaseWikiClient, dept: string) {
  return fetchPages<EventRow>((from, to) => {
    const query = supabase
      .from("wiki_move_events")
      .select("id,item_id,from_title,to_department_id,created_at")
      .eq("action", "reassigned")
    const filtered =
      dept === WIKI_MOVE_ALL_DEPARTMENTS
        ? query
        : dept === WIKI_MOVE_UNASSIGNED
          ? query.is("to_department_id", null)
          : query.eq("to_department_id", dept)
    return filtered
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to)
  })
}

function requestedDeptKey(dept: string | undefined): string | null {
  const value = dept?.trim() ?? ""
  if (
    value === WIKI_MOVE_ALL_DEPARTMENTS ||
    value === WIKI_MOVE_UNASSIGNED
  ) {
    return value
  }
  if (value && DEPARTMENT_UUID.test(value)) return value
  return null
}

function toEvents(rows: EventRow[]): WikiMoveReassignment[] {
  return rows.map((row) => ({
    eventId: row.id,
    itemId: row.item_id,
    fromTitle: row.from_title,
    toDepartmentId: row.to_department_id,
    createdAt: row.created_at,
  }))
}

async function loadNames(
  supabase: SupabaseWikiClient,
  user: { id: string; name: string }
) {
  const names: Record<string, string> = {}
  try {
    const { data, error } = await supabase.rpc(
      "list_permission_directory_users"
    )
    if (!error) {
      for (const person of (data ?? []) as DirectoryUser[]) {
        const name =
          person.full_name?.trim() || person.email?.split("@")[0] || ""
        if (person.user_id && name) names[person.user_id] = name
      }
    }
  } catch {
    // Names are optional. The decision still shows the time.
  }
  if (!names[user.id]) names[user.id] = user.name
  return names
}

export async function loadWikiMoveTracker(
  supabase: SupabaseWikiClient,
  user: { id: string; name: string },
  query: WikiMoveQuery = {}
) {
  // The visible list is one department (or all of them), in one read. A narrow
  // id read in the same round tells the filter which teams have items.
  const firstKey = requestedDeptKey(query.dept) ?? WIKI_MOVE_ALL_DEPARTMENTS
  const [
    departmentRows,
    presenceRows,
    firstItems,
    firstEvents,
    archivedNodes,
    names,
  ] = await Promise.all([
    fetchPages<WikiMoveDepartmentOption>((from, to) =>
      supabase
        .from("support_directory_sections")
        .select("id,title,sort_order")
        .eq("kind", "department")
        .order("sort_order", { ascending: true })
        .order("title", { ascending: true })
        .range(from, to)
        .then((result) => ({
          data: (result.data ?? []).map((row) => ({
            id: String(row.id),
            title: String(row.title),
            sortOrder: Number(row.sort_order ?? 0),
          })),
          error: result.error,
        }))
    ),
    fetchPages<{ id: string; department_id: string | null }>((from, to) =>
      supabase
        .from("wiki_move_items")
        .select("id,department_id")
        .order("id")
        .range(from, to)
    ),
    itemsForFilter(supabase, firstKey),
    eventsForFilter(supabase, firstKey),
    fetchArchivedWikiNodes(supabase),
    loadNames(supabase, user),
  ])

  const occupiedDepartmentIds = [
    ...new Set(presenceRows.map((row) => row.department_id)),
  ]
  const departmentIds = departmentRows.map((department) => department.id)
  const defaultDepartmentId = defaultWikiMoveDepartment(
    occupiedDepartmentIds.map((departmentId) => ({ departmentId })),
    departmentRows
  )
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value) params.set(key, value)
  }
  const filters = parseWikiMoveFilters(params, {
    departmentIds,
  })
  let itemRows = firstItems
  let eventRows = firstEvents
  if (filters.dept !== firstKey) {
    ;[itemRows, eventRows] = await Promise.all([
      itemsForFilter(supabase, filters.dept),
      eventsForFilter(supabase, filters.dept),
    ])
  }

  const items = itemRows.map(toItem)
  const events = toEvents(eventRows)

  return {
    items,
    departments: departmentRows,
    events,
    names,
    archivedNodes: archivedNodes as WikiNodeRow[],
    signature: `${wikiMoveTrackerSignature(items, events)}:${filters.dept}`,
    currentUserId: user.id,
    filters,
    departmentIds,
    defaultDepartmentId,
    occupiedDepartmentIds,
  }
}
