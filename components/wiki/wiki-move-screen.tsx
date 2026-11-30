import { WikiMoveTracker } from "@/components/wiki/wiki-move-tracker"
import { loadWikiMoveTracker } from "@/lib/wiki-move-data"
import {
  defaultWikiMoveDepartment,
  parseWikiMoveFilters,
} from "@/lib/wiki-move-view"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import type { WikiNodeRow } from "@/lib/wiki"

export async function WikiMoveScreen({
  nodes,
  userId,
  userName,
  query,
}: {
  nodes: WikiNodeRow[]
  userId: string
  userName: string
  query: {
    dept?: string
    source?: string
    status?: string
    q?: string
  }
}) {
  const supabase = await createSupabaseServerClient()
  const data = await loadWikiMoveTracker(supabase, {
    id: userId,
    name: userName,
  })
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) {
    if (value) params.set(key, value)
  }
  const departmentIds = data.departments.map((department) => department.id)
  const defaultDepartmentId = defaultWikiMoveDepartment(
    data.items,
    data.departments
  )
  const filters = parseWikiMoveFilters(params, {
    departmentIds,
    defaultDepartmentId,
  })

  return (
    <WikiMoveTracker
      initialFilters={filters}
      initialItems={data.items}
      initialEvents={data.events}
      departments={data.departments}
      names={data.names}
      nodes={nodes}
      archivedNodes={data.archivedNodes}
      signature={data.signature}
      currentUserId={data.currentUserId}
      departmentIds={departmentIds}
      defaultDepartmentId={defaultDepartmentId}
    />
  )
}
