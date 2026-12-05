import "server-only"

import { createSupabaseAdminClient } from "@/lib/supabase/admin"
import {
  fetchCurrentRevision,
  fetchWikiNodes,
  isPublishedWikiBranch,
  type WikiNodeRow,
} from "@/lib/wiki"
import { archiveKnowledgeSource, indexWikiPage } from "@/lib/wiki-ai"
import {
  applyWikiReindex,
  wikiReindexDecision,
  type WikiReindexReason,
} from "@/lib/wiki-autosave"
import { buildNumericWikiPath } from "@/lib/wiki-paths"

const NODE_COLUMNS =
  "id,short_id,parent_id,type,slug,title,status,sort_order,tags,import_content_hash,current_revision_id,content_version,indexed_content_version,knowledge_indexed_at,created_by,updated_by,created_at,updated_at"

function asNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return null
}

export async function reindexWikiAutosavePage({
  nodeId,
  reason,
  now = Date.now(),
}: {
  nodeId: string
  reason: WikiReindexReason
  now?: number
}) {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin
    .from("wiki_nodes")
    .select(NODE_COLUMNS)
    .eq("id", nodeId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data || data.type !== "page") {
    return { ok: false as const, status: "missing" as const }
  }

  const node = data as WikiNodeRow
  const nodes = await fetchWikiNodes(admin)
  const tree = nodes.some((item) => item.id === node.id) ? nodes : [...nodes, node]
  const contentVersion = asNumber(node.content_version) ?? 0
  const indexedContentVersion =
    node.indexed_content_version == null
      ? null
      : asNumber(node.indexed_content_version)
  const preliminary = wikiReindexDecision({
    reason,
    contentVersion,
    indexedContentVersion,
    knowledgeIndexedAt: node.knowledge_indexed_at ?? null,
    now,
  })
  if (preliminary !== "index") {
    return { ok: true as const, status: preliminary }
  }

  const { data: claimData, error: claimError } = await admin.rpc("claim_wiki_reindex", {
    p_node_id: nodeId,
  })
  if (claimError) throw new Error(claimError.message)
  const claim =
    claimData && typeof claimData === "object"
      ? (claimData as { claimed?: boolean; reason?: string })
      : null
  if (!claim?.claimed) {
    const reasonText = claim?.reason === "current" ? "current" : "throttled"
    return { ok: true as const, status: reasonText as "current" | "throttled" }
  }

  const outcome = await applyWikiReindex({
    reason,
    contentVersion,
    indexedContentVersion,
    knowledgeIndexedAt: node.knowledge_indexed_at ?? null,
    now,
    index: async () => {
      if (node.status === "draft" && node.import_content_hash) {
        await archiveKnowledgeSource({
          supabase: admin,
          sourceType: "wiki_page",
          sourceId: node.id,
        })
        return
      }
      const revision = await fetchCurrentRevision(admin, node)
      await indexWikiPage({
        supabase: admin,
        node,
        revision,
        path: buildNumericWikiPath(tree, node),
        isPublished: isPublishedWikiBranch(tree, node),
      })
    },
    stamp: async (version) => {
      const { error: stampError } = await admin
        .from("wiki_nodes")
        .update({
          indexed_content_version: version,
          knowledge_indexed_at: new Date(now).toISOString(),
        })
        .eq("id", node.id)
        .eq("content_version", version)
      if (stampError) throw new Error(stampError.message)
    },
  })
  return { ok: true as const, status: outcome }
}

export async function reindexStaleWikiPages(limit = 20) {
  const admin = createSupabaseAdminClient()
  const { data, error } = await admin.rpc("list_wiki_pages_needing_reindex", {
    p_limit: limit,
  })
  if (error) throw new Error(error.message)
  const rows = Array.isArray(data) ? data : []
  let indexed = 0
  let failed = 0
  for (const row of rows) {
    const nodeId = typeof row?.id === "string" ? row.id : ""
    if (!nodeId) continue
    try {
      const result = await reindexWikiAutosavePage({ nodeId, reason: "safety_net" })
      if (result.ok && result.status === "indexed") indexed += 1
    } catch (reindexError) {
      failed += 1
      const message =
        reindexError instanceof Error ? reindexError.message : "Unknown error"
      console.error("Wiki autosave reindex failed", {
        nodeId,
        message: message.slice(0, 300),
      })
    }
  }
  return { indexed, failed, listed: rows.length }
}
