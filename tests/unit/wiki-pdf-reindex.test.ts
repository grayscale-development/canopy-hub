import { beforeEach, describe, expect, it, vi } from "vitest"

const indexed = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const extracted = vi.hoisted(() => {
  const state: {
    impl: (file?: { name?: string }) => Promise<string>
  } = {
    impl: async () => "Password Reset body",
  }
  return state
})

vi.mock("@/lib/wiki-ai", () => ({
  indexWikiAsset: vi.fn(async (input: Record<string, unknown>) => {
    indexed.push(input)
  }),
}))

vi.mock("@/lib/wiki-extract", () => ({
  extractWikiDocumentText: vi.fn(async (file?: { name?: string }) =>
    extracted.impl(file)
  ),
  clipWikiExtractError: (error: unknown) =>
    error instanceof Error ? error.message : "PDF text extraction failed.",
}))

import { indexWikiAsset } from "@/lib/wiki-ai"
import { reindexWikiPdfs } from "@/lib/wiki-pdf-reindex"

const page = {
  id: "page",
  short_id: 2,
  parent_id: null,
  type: "page",
  slug: "it",
  title: "IT",
  status: "published",
  sort_order: 0,
  tags: [],
  import_content_hash: null,
  current_revision_id: null,
  created_by: null,
  updated_by: null,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
}

function asset(overrides: Record<string, unknown>) {
  return {
    id: "asset",
    node_id: "page",
    storage_bucket: "Wiki",
    storage_path: "page/asset/reset.pdf",
    file_name: "reset.pdf",
    mime_type: "application/pdf",
    size_bytes: 10,
    kind: "document",
    title: null,
    description: null,
    alt_text: null,
    extracted_text: null,
    status: "active",
    created_by: null,
    updated_by: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  }
}

function client(assets: Array<Record<string, unknown>>) {
  const updates: Array<Record<string, unknown>> = []
  const queries: Array<{
    filters: Array<[string, unknown]>
    orders: Array<{ column: string; ascending: boolean }>
    range: [number, number] | null
  }> = []
  const from = (table: string) => {
    const filters: Array<[string, unknown]> = []
    const orders: Array<{ column: string; ascending: boolean }> = []
    let range: [number, number] | null = null
    const chain: Record<string, unknown> = {
      select: () => chain,
      or: () => chain,
      eq: (column: string, value: unknown) => {
        filters.push([column, value])
        return chain
      },
      order: (column: string, options?: { ascending?: boolean }) => {
        orders.push({ column, ascending: options?.ascending !== false })
        return chain
      },
      range: (start: number, end: number) => {
        range = [start, end]
        return chain
      },
      update: (row: Record<string, unknown>) => {
        updates.push(row)
        return chain
      },
      then: (resolve: (value: unknown) => void) => {
        if (table === "wiki_nodes") {
          resolve({ data: [page], error: null })
          return
        }
        const pageRange = range
        if (!pageRange) {
          resolve({ error: null })
          return
        }
        queries.push({
          filters: [...filters],
          orders: [...orders],
          range: pageRange,
        })
        let rows = assets.slice()
        for (const [column, value] of filters) {
          rows = rows.filter((row) => row[column] === value)
        }
        rows.sort((left, right) => {
          for (const order of orders) {
            const leftValue = String(left[order.column] ?? "")
            const rightValue = String(right[order.column] ?? "")
            if (leftValue < rightValue) return order.ascending ? -1 : 1
            if (leftValue > rightValue) return order.ascending ? 1 : -1
          }
          return 0
        })
        resolve({
          data: rows.slice(pageRange[0], pageRange[1] + 1),
          error: null,
        })
      },
    }
    return chain
  }
  return {
    updates,
    queries,
    supabase: {
      from,
      storage: {
        from: () => ({
          download: async (storagePath: string) => {
            if (storagePath.includes("missing")) {
              return { data: null, error: { message: "Object not found" } }
            }
            return {
              data: new Blob(["%PDF"]),
              error: null,
            }
          },
        }),
      },
    },
  }
}

describe("reindexWikiPdfs", () => {
  beforeEach(() => {
    indexed.length = 0
    extracted.impl = async () => "Password Reset body"
    vi.mocked(indexWikiAsset).mockImplementation(async (input) => {
      indexed.push(input as unknown as Record<string, unknown>)
      return "source"
    })
  })

  it("rewrites PDF text and records an error without dropping a previous success", async () => {
    const { supabase, updates } = client([
      asset({ id: "ok" }),
      asset({
        id: "note",
        kind: "image",
        mime_type: "image/png",
        file_name: "logo.png",
      }),
      asset({ id: "bad", file_name: "bad.pdf", storage_path: "page/bad.pdf" }),
      asset({
        id: "kept",
        file_name: "kept.pdf",
        extracted_text: "already indexed",
      }),
    ])
    extracted.impl = async (file?: { name?: string }) => {
      if (file && "name" in (file as object) && (file as File).name !== "reset.pdf") {
        throw new Error("DOMMatrix is not defined")
      }
      return "Password Reset body"
    }
    const result = await reindexWikiPdfs(supabase as never)
    expect(result.indexed).toBe(1)
    expect(result.failed).toBe(2)
    expect(result.skipped).toBe(0)
    expect(updates).toEqual([{ extracted_text: "Password Reset body" }])
    expect(indexed).toHaveLength(2)
    expect(indexed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          extractError: null,
          asset: expect.objectContaining({ id: "ok" }),
        }),
        expect.objectContaining({
          extractError: "DOMMatrix is not defined",
          asset: expect.objectContaining({ id: "bad" }),
        }),
      ])
    )
    expect(indexed.some((call) => (call.asset as { id: string }).id === "kept")).toBe(
      false
    )
  })

  it("pages active PDFs by created_at and id and skips archived rows", async () => {
    const assets = Array.from({ length: 1001 }, (_, index) =>
      asset({
        id: `pdf-${String(index).padStart(4, "0")}`,
        file_name: `file-${index}.pdf`,
        storage_path: `page/file-${index}.pdf`,
        created_at: "2026-01-01T00:00:00Z",
      })
    )
    assets.push(
      asset({
        id: "archived",
        status: "archived",
        file_name: "archived.pdf",
        storage_path: "page/archived.pdf",
      })
    )
    const { supabase, queries, updates } = client(assets)
    const result = await reindexWikiPdfs(supabase as never)
    expect(result.indexed).toBe(1001)
    expect(result.failed).toBe(0)
    expect(queries.map((query) => query.range)).toEqual([
      [0, 999],
      [1000, 1999],
    ])
    expect(queries[0]?.orders).toEqual([
      { column: "created_at", ascending: true },
      { column: "id", ascending: true },
    ])
    expect(queries[0]?.filters).toContainEqual(["status", "active"])
    expect(updates).toHaveLength(1001)
    expect(indexed.some((call) => (call.asset as { id: string }).id === "archived")).toBe(
      false
    )
  })

  it("keeps stored text when a parse is empty or the index write fails", async () => {
    const { supabase, updates } = client([
      asset({
        id: "blank",
        file_name: "blank.pdf",
        extracted_text: "already indexed",
      }),
      asset({
        id: "saved",
        file_name: "saved.pdf",
        storage_path: "page/saved.pdf",
      }),
      asset({
        id: "missing",
        file_name: "missing.pdf",
        storage_path: "page/missing.pdf",
      }),
    ])
    extracted.impl = async (file?: { name?: string }) => {
      if (file?.name === "blank.pdf") return "  "
      return "Password Reset body"
    }
    vi.mocked(indexWikiAsset).mockImplementation(async (input) => {
      indexed.push(input as unknown as Record<string, unknown>)
      if (input.asset.id === "saved") {
        throw new Error("chunk insert failed")
      }
      return "source"
    })
    const result = await reindexWikiPdfs(supabase as never)
    expect(result.failed).toBe(3)
    expect(result.indexed).toBe(0)
    expect(updates).toEqual([{ extracted_text: "Password Reset body" }])
    expect(indexed).toHaveLength(2)
    expect(indexed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          extractError: null,
          asset: expect.objectContaining({ id: "saved" }),
        }),
        expect.objectContaining({
          extractError: "Object not found",
          asset: expect.objectContaining({ id: "missing" }),
        }),
      ])
    )
    expect(indexed.some((call) => (call.asset as { id: string }).id === "blank")).toBe(
      false
    )
  })

  it("continues after the filename fallback index throws", async () => {
    const { supabase } = client([
      asset({ id: "bad", file_name: "bad.pdf" }),
      asset({ id: "ok", file_name: "ok.pdf", storage_path: "page/ok.pdf" }),
    ])
    extracted.impl = async (file?: { name?: string }) => {
      if (file?.name === "bad.pdf") throw new Error("DOMMatrix is not defined")
      return "Password Reset body"
    }
    vi.mocked(indexWikiAsset).mockImplementation(async (input) => {
      if (input.extractError) throw new Error("index failed")
      indexed.push(input as unknown as Record<string, unknown>)
      return "source"
    })
    const result = await reindexWikiPdfs(supabase as never)
    expect(result.failed).toBe(1)
    expect(result.indexed).toBe(1)
    expect(result.failedIds).toEqual(["bad"])
  })
})
