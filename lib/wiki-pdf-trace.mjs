// Routes that import lib/wiki-extract. pdf.js then import()s
// legacy/build/pdf.worker.mjs. That specifier is not a literal, so the file
// tracer drops it unless these routes include it.
export const pdfJsWorkerTrace =
  "./node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"

export const wikiPdfSelfTestFixture =
  "./tests/fixtures/wiki-samples/it-password-reset-doc.pdf"

export const wikiPdfExtractRoutes = [
  "/api/wiki/assets/[assetId]",
  "/api/wiki/chat",
  "/api/wiki/extract/selftest",
  "/api/wiki/import",
  "/api/wiki/reindex",
  "/api/wiki/upload",
  "/settings/[section]",
]

// Turbopack matches include keys against the page name `app/api/wiki/chat/route`
// (app_function_name). The glob is unanchored, so `/api/wiki/chat` also matches
// `app/api/wiki/chat/flag/route`. The `/route` or `/page` suffix does not.
// outputFileTracingExcludes only skips modules during the graph walk. It does
// not remove a file added by an include. Brackets are a character class.
export function wikiPdfTraceKey(route) {
  const suffix = route.startsWith("/api/") ? "/route" : "/page"
  return `app${route}${suffix}`.replaceAll("[", "\\[").replaceAll("]", "\\]")
}

export function wikiPdfTracingIncludes() {
  return Object.fromEntries(
    wikiPdfExtractRoutes.map((route) => [
      wikiPdfTraceKey(route),
      route === "/api/wiki/extract/selftest"
        ? [pdfJsWorkerTrace, wikiPdfSelfTestFixture]
        : [pdfJsWorkerTrace],
    ])
  )
}
