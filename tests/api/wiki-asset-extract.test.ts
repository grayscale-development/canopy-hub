import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const indexed = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const updates = vi.hoisted(() => [] as Array<Record<string, unknown>>)
const state = vi.hoisted(() => ({
  extractedText: null as string | null,
  extract: async (): Promise<string> => {
    throw new Error("DOMMatrix is not defined")
  },
}))

vi.mock("@/lib/permissions", () => ({
  userHasPermissionCode: async () => true,
}))

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    storage: {
      from: () => ({
        download: async () => ({
          data: new Blob(["%PDF"]),
          error: null,
        }),
      }),
    },
  }),
}))

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: { id: "admin" } } }),
    },
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({
          data: {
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
            extracted_text: state.extractedText,
            status: "active",
            created_by: null,
            updated_by: null,
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
          },
          error: null,
        }),
        update: (row: Record<string, unknown>) => {
          updates.push(row)
          return chain
        },
        single: async () => ({
          data: {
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
            status: "active",
            created_by: null,
            updated_by: "admin",
            created_at: "2026-01-01T00:00:00Z",
            updated_at: "2026-01-01T00:00:00Z",
            extracted_text: updates.at(-1)?.extracted_text ?? null,
          },
          error: null,
        }),
      }
      return chain
    },
  }),
}))

vi.mock("@/lib/wiki-extract", () => ({
  extractWikiDocumentText: () => state.extract(),
  extractWikiVideoText: async () => "",
  clipWikiExtractError: (error: unknown) =>
    error instanceof Error && error.message
      ? error.message
      : "PDF text extraction failed.",
}))

vi.mock("@/lib/wiki-ai", () => ({
  indexWikiAsset: vi.fn(async (input: Record<string, unknown>) => {
    indexed.push(input)
  }),
}))

vi.mock("@/lib/wiki", async () => {
  const actual = await vi.importActual<typeof import("@/lib/wiki")>("@/lib/wiki")
  return {
    ...actual,
    fetchWikiNodes: async () => [
      {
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
      },
    ],
  }
})

import { POST } from "@/app/api/wiki/assets/[assetId]/route"

function request() {
  return new NextRequest("http://localhost/api/wiki/assets/asset", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "extract" }),
  })
}

describe("POST extract preserves stored PDF text", () => {
  beforeEach(() => {
    indexed.length = 0
    updates.length = 0
    state.extractedText = null
    state.extract = async () => {
      throw new Error("DOMMatrix is not defined")
    }
  })

  it("records the error when the asset has no text yet", async () => {
    const response = await POST(request(), {
      params: Promise.resolve({ assetId: "asset" }),
    })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.extractError).toBe("DOMMatrix is not defined")
    expect(updates).toEqual([{ extracted_text: null, updated_by: "admin" }])
    expect(indexed).toEqual([
      expect.objectContaining({
        extractError: "DOMMatrix is not defined",
      }),
    ])
  })

  it("does not clear stored text or chunks when extraction throws", async () => {
    state.extractedText = "already indexed"
    const response = await POST(request(), {
      params: Promise.resolve({ assetId: "asset" }),
    })
    expect(response.status).toBe(500)
    const body = await response.json()
    expect(body.ok).toBe(false)
    expect(body.extractError).toBe("DOMMatrix is not defined")
    expect(body.extractedText).toBe("already indexed")
    expect(updates).toEqual([])
    expect(indexed).toEqual([])
  })

  it("does not replace stored text with an empty parse", async () => {
    state.extractedText = "already indexed"
    state.extract = async () => "  "
    const response = await POST(request(), {
      params: Promise.resolve({ assetId: "asset" }),
    })
    expect(response.status).toBe(500)
    expect(updates).toEqual([])
    expect(indexed).toEqual([])
  })
})
