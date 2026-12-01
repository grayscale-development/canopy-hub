import { WikiMoveTracker } from "@/components/wiki/wiki-move-tracker"
import { loadWikiMoveTracker, type WikiMoveQuery } from "@/lib/wiki-move-data"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import {
  fetchWikiNodes,
  isMissingWikiSchemaError,
  type WikiNodeRow,
} from "@/lib/wiki"

export async function WikiMoveScreen({
  userId,
  userName,
  query,
}: {
  userId: string
  userName: string
  query: WikiMoveQuery
}) {
  const supabase = await createSupabaseServerClient()
  let nodes: WikiNodeRow[]
  let data: Awaited<ReturnType<typeof loadWikiMoveTracker>>
  try {
    ;[nodes, data] = await Promise.all([
      fetchWikiNodes(supabase),
      loadWikiMoveTracker(supabase, { id: userId, name: userName }, query),
    ])
  } catch (error) {
    if (isMissingWikiSchemaError(error)) {
      return { missingSchema: true as const }
    }
    throw error
  }

  return {
    missingSchema: false as const,
    node: (
      <WikiMoveTracker
        initialFilters={data.filters}
        initialItems={data.items}
        initialEvents={data.events}
        departments={data.departments}
        names={data.names}
        nodes={nodes}
        archivedNodes={data.archivedNodes}
        signature={data.signature}
        currentUserId={data.currentUserId}
        departmentIds={data.departmentIds}
        defaultDepartmentId={data.defaultDepartmentId}
        occupiedDepartmentIds={data.occupiedDepartmentIds}
      />
    ),
  }
}
