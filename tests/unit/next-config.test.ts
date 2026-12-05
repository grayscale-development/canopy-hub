import { describe, expect, it } from "vitest"

describe("Next configuration", () => {
  it("permits full wiki documents above the legacy 1MB Server Action limit", async () => {
    const { default: nextConfig } = await import("../../next.config.mjs")

    expect(nextConfig.experimental?.serverActions?.bodySizeLimit).toBe("260mb")
  })

  it("keeps jsdom external so the server runtime can load its ESM dependencies", async () => {
    const { default: nextConfig } = await import("../../next.config.mjs")

    expect(nextConfig.serverExternalPackages).toEqual(
      expect.arrayContaining(["pdf-parse", "jsdom"])
    )
  })

  it("traces the pdf.js worker into every route that extracts PDFs", async () => {
    const { default: nextConfig } = await import("../../next.config.mjs")
    const worker =
      "./node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"
    const fixture = "./tests/fixtures/wiki-samples/it-password-reset-doc.pdf"

    expect(nextConfig.outputFileTracingIncludes).toEqual({
      "app/api/wiki/assets/\\[assetId\\]/route": [worker],
      "app/api/wiki/chat/route": [worker],
      "app/api/wiki/extract/selftest/route": [worker, fixture],
      "app/api/wiki/import/route": [worker],
      "app/api/wiki/reindex/route": [worker],
      "app/api/wiki/upload/route": [worker],
      "app/settings/\\[section\\]/page": [worker],
    })
    expect(nextConfig.outputFileTracingExcludes).toBeUndefined()
  })
})
