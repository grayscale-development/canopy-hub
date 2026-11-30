import {
  fetchArchivedWikiNodes,
  type SupabaseWikiClient,
  type WikiNodeRow,
} from "@/lib/wiki"
import type { WikiMoveReason, WikiMoveSource } from "@/lib/wiki-move"
import {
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

export async function loadWikiMoveTracker(
  supabase: SupabaseWikiClient,
  user: { id: string; name: string }
) {
  // One item read (paged past PostgREST's 1,000-row cap) plus one reassignment
  // read. Progress is counted from those rows, not per department.
  const [itemRows, departmentRows, eventRows, archivedNodes] =
    await Promise.all([
      fetchPages<ItemRow>((from, to) =>
        supabase
          .from("wiki_move_items")
          .select(
            "id,source,title,url,item_type,folder_path,old_pages,unreadable,note,department_id,department_title_snapshot,status,hub_node_id,reason,decision_note,decided_by,decided_at,version,needs_recheck,missing_from_crawl"
          )
          .order("id")
          .range(from, to)
      ),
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
      fetchPages<EventRow>((from, to) =>
        supabase
          .from("wiki_move_events")
          .select("id,item_id,from_title,to_department_id,created_at")
          .eq("action", "reassigned")
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to)
      ),
      fetchArchivedWikiNodes(supabase),
    ])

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

  const items = itemRows.map(toItem)
  const events: WikiMoveReassignment[] = eventRows.map((row) => ({
    eventId: row.id,
    itemId: row.item_id,
    fromTitle: row.from_title,
    toDepartmentId: row.to_department_id,
    createdAt: row.created_at,
  }))

  return {
    items,
    departments: departmentRows,
    events,
    names,
    archivedNodes: archivedNodes as WikiNodeRow[],
    signature: wikiMoveTrackerSignature(items, events),
    currentUserId: user.id,
  }
}
