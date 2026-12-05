import { describe, expect, it } from "vitest"
import { createEmbeddingsWithOpenAI } from "@/lib/ai/provider"
import {
  EMBEDDING_THRESHOLD,
  hashDuplicatePassage,
  loadDuplicateCorpus,
  NEAR_EXACT_THRESHOLD,
  nearExactScore,
  wikiPassages,
} from "@/lib/wiki-duplicates"
import pairs from "@/tests/fixtures/wiki-duplicates/pairs.json"

function metrics(actual: boolean[], expected: boolean[]) {
  const tp = actual.filter((value, i) => value && expected[i]).length
  const fp = actual.filter((value, i) => value && !expected[i]).length
  const fn = actual.filter((value, i) => !value && expected[i]).length
  return { precision: tp / (tp + fp), recall: tp / (tp + fn) }
}

function cosine(a: number[], b: number[]) {
  const dot = a.reduce((sum, value, i) => sum + value * b[i], 0)
  return (
    dot /
    Math.sqrt(
      a.reduce((sum, value) => sum + value * value, 0) *
        b.reduce((sum, value) => sum + value * value, 0)
    )
  )
}

describe("duplicate matching fixture", () => {
  it("hashes normalized passage text and changes when the text changes", () => {
    expect(hashDuplicatePassage("A   passage\nwith text!")).toBe(
      hashDuplicatePassage("a passage with text")
    )
    expect(hashDuplicatePassage("A passage with text")).not.toBe(
      hashDuplicatePassage("A passage with different text")
    )
  })
  it("reports the measured lexical and fake-vector precision and recall", async () => {
    const previous = process.env.OPENAI_EMBEDDING_MODEL
    process.env.OPENAI_EMBEDDING_MODEL = "fake-embedding"
    try {
      const examples = pairs.filter((pair) => pair.label !== "boilerplate")
      const embeddings = await createEmbeddingsWithOpenAI(
        examples.flatMap((pair) => [pair.a, pair.b])
      )
      const lexical = examples.map(
        (pair) => nearExactScore(pair.a, pair.b) >= NEAR_EXACT_THRESHOLD
      )
      const hybrid = lexical.map(
        (value, i) =>
          value ||
          cosine(embeddings[2 * i], embeddings[2 * i + 1]) >=
            EMBEDDING_THRESHOLD
      )
      const lexicalExpected = examples.map((pair) => pair.label === "duplicate")
      const hybridExpected = examples.map(
        (pair) => pair.label === "duplicate" || pair.label === "paraphrase"
      )
      const scores = {
        lexical: metrics(lexical, lexicalExpected),
        hybrid: metrics(hybrid, hybridExpected),
      }
      expect(scores).toEqual({
        lexical: { precision: 1, recall: 1 },
        hybrid: { precision: 1, recall: 0.5 },
      })
      for (const pair of pairs.filter((pair) => pair.label === "boilerplate")) {
        expect(nearExactScore(pair.a, pair.b)).toBeGreaterThanOrEqual(
          NEAR_EXACT_THRESHOLD
        )
      }
    } finally {
      if (previous === undefined) delete process.env.OPENAI_EMBEDDING_MODEL
      else process.env.OPENAI_EMBEDDING_MODEL = previous
    }
  })
  it("visits nested blocks once and skips headings and short text", () => {
    const blocks = [
      {
        id: "head",
        type: "heading",
        content: [
          { text: "A long heading that is not a passage despite its length" },
        ],
      },
      {
        id: "outer",
        type: "paragraph",
        content: [
          {
            text: "A long parent paragraph that should be checked independently.",
          },
        ],
        children: [
          {
            id: "child",
            type: "bulletListItem",
            content: [
              {
                text: "A nested item with enough meaningful content to check independently.",
              },
            ],
          },
          { id: "tiny", type: "paragraph", content: [{ text: "Short" }] },
        ],
      },
    ]
    expect(wikiPassages(blocks).map((p) => p.blockId)).toEqual([
      "outer",
      "child",
    ])
  })
})

describe("revision read batches", () => {
  function corpusClient() {
    const revisionBatches: number[] = []
    const ids = Array.from(
      { length: 25 },
      (_, index) => `page-${String(index).padStart(2, "0")}`
    )
    const client = {
      from(table: string) {
        let selected = ""
        const query = {
          select: (columns: string) => {
            selected = columns
            return query
          },
          order: () => query,
          range: () => query,
          in: (_key: string, value: unknown[]) => {
            if (table === "wiki_page_revisions")
              revisionBatches.push(value.length)
            return query
          },
          then: (resolve: (value: unknown) => unknown) => {
            const data =
              table === "wiki_page_revisions"
                ? []
                : selected === "id"
                  ? ids.map((id) => ({ id }))
                  : ids.map((id, index) => ({
                      id,
                      short_id: index + 1,
                      parent_id: null,
                      type: "page",
                      slug: id,
                      title: id,
                      status: "published",
                      current_revision_id: `rev-${id}`,
                      created_at: "2026-01-01T00:00:00.000Z",
                    }))
            return Promise.resolve({ data, error: null }).then(resolve)
          },
        }
        return query
      },
    }
    return {
      client: client as unknown as Parameters<typeof loadDuplicateCorpus>[0],
      revisionBatches,
    }
  }

  it("uses batches of 20 for the scan and 100 for an interactive read", async () => {
    const job = corpusClient()
    await loadDuplicateCorpus(job.client, true)
    expect(job.revisionBatches).toEqual([20, 5])
    const interactive = corpusClient()
    await loadDuplicateCorpus(interactive.client, false)
    expect(interactive.revisionBatches).toEqual([25])
  })
})
