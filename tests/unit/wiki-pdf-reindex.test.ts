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
  const from = (table: string) => {
    const result =
      table === "wiki_nodes"
        ? { data: [page], error: null }
        : { data: assets, error: null }
    const chain: Record<string, unknown> = {
      then: (resolve: (value: unknown) => void) => resolve(result),
    }
    for (const method of ["select", "or", "order", "range", "eq"]) {
      chain[method] = () => chain
    }
    chain.update = (row: Record<string, unknown>) => {
      updates.push(row)
      return chain
    }
    return chain
  }
  return {
    updates,
    supabase: {
      from,
      storage: {
        from: () => ({
          download: async () => ({
            data: new Blob(["%PDF"]),
            error: null,
          }),
        }),
      },
    },
  }
}

describe("reindexWikiPdfs", () => {
  beforeEach(() => {
    indexed.length = 0
    extracted.impl = async () => "Password Reset body"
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
})
