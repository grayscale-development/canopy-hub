import { buildNumericWikiPath } from "@/lib/wiki-paths"
import { indexWikiAsset } from "@/lib/wiki-ai"
import {
  clipWikiExtractError,
  extractWikiDocumentText,
} from "@/lib/wiki-extract"
import {
  fetchWikiNodes,
  isPublishedWikiBranch,
  type SupabaseWikiClient,
  type WikiAssetRow,
} from "@/lib/wiki"

const ASSET_COLUMNS =
  "id,node_id,storage_bucket,storage_path,file_name,mime_type,size_bytes,kind,title,description,alt_text,extracted_text,status,created_by,updated_by,created_at,updated_at"

export function isWikiPdfAsset(
  asset: Pick<WikiAssetRow, "kind" | "mime_type" | "file_name">
) {
  if (asset.kind !== "document") return false
  return (
    asset.mime_type === "application/pdf" ||
    asset.file_name.toLowerCase().endsWith(".pdf")
  )
}

async function mapPool<T>(
  items: T[],
  concurrency: number,
  task: (item: T) => Promise<void>
) {
  let next = 0
  const workers = Array.from(
    { length: Math.min(Math.max(concurrency, 1), items.length) },
    async () => {
      while (next < items.length) {
        const current = items[next]
        next += 1
        await task(current)
      }
    }
  )
  await Promise.all(workers)
}

export async function reindexWikiPdfs(supabase: SupabaseWikiClient) {
  const nodes = await fetchWikiNodes(supabase)
  const assets: WikiAssetRow[] = []
  for (let start = 0; ; start += 1000) {
    const { data, error } = await supabase
      .from("wiki_assets")
      .select(ASSET_COLUMNS)
      .eq("status", "active")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(start, start + 999)
    if (error) throw new Error(error.message)
    const page = (data ?? []) as WikiAssetRow[]
    assets.push(...page)
    if (page.length < 1000) break
  }

  const pdfs = assets.filter(isWikiPdfAsset)
  let indexed = 0
  let failed = 0
  let skipped = 0
  const failedIds: string[] = []

  await mapPool(pdfs, 4, async (asset) => {
    const pageNode = nodes.find((node) => node.id === asset.node_id)
    if (!pageNode || pageNode.type !== "page") {
      skipped += 1
      return
    }
    const pagePath = buildNumericWikiPath(nodes, pageNode)
    const isPagePublished = isPublishedWikiBranch(nodes, pageNode)
    const indexBase = {
      supabase,
      pageTitle: pageNode.title,
      pagePath,
      isPagePublished,
    }
    let savedText: string | null | undefined
    try {
      const { data, error } = await supabase.storage
        .from(asset.storage_bucket)
        .download(asset.storage_path)
      if (error || !data) {
        throw new Error(error?.message || "Unable to read document file.")
      }
      const file = new File([data], asset.file_name, {
        type: asset.mime_type || "application/pdf",
      })
      const text = (await extractWikiDocumentText(file)).trim()
      if (!text && asset.extracted_text?.trim()) {
        throw new Error("PDF text extraction returned no text.")
      }
      const extractedText = text || null
      const { error: updateError } = await supabase
        .from("wiki_assets")
        .update({ extracted_text: extractedText })
        .eq("id", asset.id)
      if (updateError) throw new Error(updateError.message)
      savedText = extractedText
      await indexWikiAsset({
        ...indexBase,
        asset: { ...asset, extracted_text: extractedText },
        extractError: null,
      })
      indexed += 1
    } catch (error) {
      failed += 1
      if (failedIds.length < 50) failedIds.push(asset.id)
      // The body is already stored. Indexing the old empty asset would
      // replace those chunks with the filename line.
      if (savedText !== undefined || asset.extracted_text?.trim()) return
      try {
        await indexWikiAsset({
          ...indexBase,
          asset,
          extractError: clipWikiExtractError(error),
        })
      } catch {
        // The id is already in failedIds. Keep the rest of the pool running.
      }
    }
  })

  return { indexed, failed, skipped, failedIds }
}
