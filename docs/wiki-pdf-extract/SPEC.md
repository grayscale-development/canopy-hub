# Wiki PDF text extraction on Vercel

Milo cannot answer from wiki PDF attachments. Extraction throws while the serverless function loads `pdf-parse`, the handler keeps an empty `wiki_assets.extracted_text`, and the knowledge index stores one chunk that is only the filename line. This document is the design. Code that follows it lives on `fix/wiki-pdf-extract`. Nothing here connects to staging or production, sends a message, or touches other worktrees.

## Problem

Production evidence, read-only, 4 Dec 2026:

- Vercel runtime error: `Wiki document extraction failed Error: Failed to load external module pdf-parse-e937620d5720ba7a: ReferenceError: DOMMatrix is not defined`. Route `/api/wiki/assets/[assetId]`. First seen 2026-11-04. Last seen 2026-12-03 21:09:57Z.
- All 195 active PDF `knowledge_sources` rows (`source_type = 'wiki_asset'`) have exactly one chunk, and that chunk is only the filename line.
- `wiki_assets.extracted_text` is empty for all 195 PDFs.

`POST /api/wiki/assets/[assetId]` with `action: "extract"` catches the throw, logs it, and writes `extracted_text` null (`app/api/wiki/assets/[assetId]/route.ts`). Upload does the same and then calls `indexWikiAsset`. `indexWikiAsset` indexes `title`, `description`, `alt_text`, and `file_name` when `extracted_text` is empty (`lib/wiki-ai.ts`). Search only returns `knowledge_sources.status = 'active'` (`202610090001_milo_effective_knowledge_access.sql`), so the filename chunk is searchable and the PDF body is not.

`knowledge_sources.error_message` already exists (`202607280008_wiki_rag_chat.sql`) and is writable by `indexKnowledgeSource`, but no caller passes it. Failures are invisible except in Vercel logs.

## Root cause (verified)

`lib/wiki-extract.ts` loads text with `await import("pdf-parse")`. The installed package is `pdf-parse` 2.4.5, listed in `serverExternalPackages` (`next.config.mjs`). Its dependency `pdfjs-dist` 5.4.296 (legacy build `pdf.mjs`) polyfills browser globals from `@napi-rs/canvas` when `isNodeJS` is true:

```text
pdf.mjs ~14336  require("@napi-rs/canvas") inside try/catch, then warn
pdf.mjs ~14348  if DOMMatrix is still missing, warn and continue
pdf.mjs ~15620  const SCALE_MATRIX = new DOMMatrix()   // module scope
```

`@napi-rs/canvas` 0.1.80 is a normal dependency of `pdf-parse` and of `pdfjs-dist`, not a peer. Its Skia binding is an optional per-platform package (`@napi-rs/canvas-linux-x64-gnu`, `@napi-rs/canvas-darwin-arm64`, and the other targets in `optionalDependencies`). `index.js` loads that native binding before it re-exports `DOMMatrix`. `geometry.js` in the same package is pure JavaScript (`DOMMatrix`, `DOMPoint`, `DOMRect`) and does not load Skia.

On this Mac, pnpm installed only `@napi-rs/canvas-darwin-arm64`. A local Node process can therefore load the native package, install `DOMMatrix`, and extract text. That is why unit tests pass on a developer machine and still fail on Vercel.

Reproduction, canvas package unresolvable (`scripts` preload throws `MODULE_NOT_FOUND` for the exact specifier `@napi-rs/canvas`, which is what `pdf.mjs` requires):

```text
Warning: Cannot load "@napi-rs/canvas" package: "Error: Cannot find module '@napi-rs/canvas'".
Warning: Cannot polyfill `DOMMatrix`, rendering may be broken.
Warning: Cannot polyfill `ImageData`, rendering may be broken.
Warning: Cannot polyfill `Path2D`, rendering may be broken.
ReferenceError: DOMMatrix is not defined
```

That `ReferenceError` is thrown while `pdf-parse` is still evaluating. Next wraps an external package in a hashed module id. The current production build of this commit (`281899a`) writes that id into the asset route trace as `node_modules/pdf-parse-e937620d5720ba7a`. The Vercel message is that wrapper plus this `ReferenceError`.

`next build` of unmodified `origin/main` then inspects `.next/server/app/api/wiki/assets/[assetId]/route.js.nft.json`:

| Check | Result |
| --- | --- |
| Trace file count | 149 |
| `pdf-parse` ESM entry and `pdfjs-dist/legacy/build/pdf.mjs` | Present |
| External id `pdf-parse-e937620d5720ba7a` | Present (same hash as production) |
| `@napi-rs/canvas`, `geometry.js`, `skia`, `linux-x64-gnu` | Absent from this trace and from every other `*.nft.json` under `.next/server` |

The dynamic `require("@napi-rs/canvas")` inside `pdf.mjs` is not followed by the file tracer. On Vercel linux x64 the require throws (the optional binary is not in the function), the polyfill is skipped, and `new DOMMatrix()` aborts the module. Node on Vercel is 22 or 24, so `process.getBuiltinModule("module").createRequire` itself is available. The failure is the missing native module, not a missing Node API.

`pdf-parse`'s documented serverless workaround (`import 'pdf-parse/worker'` or `CanvasFactory` from `pdf-parse/worker`, README and `docs/troubleshooting.md`) imports `@napi-rs/canvas` at the top of `dist/worker/esm/index.js` and assigns `global.DOMMatrix` from that native module. It does not extract text without Skia. Adding the linux binary to `serverExternalPackages` / `outputFileTracingIncludes` would ship a native addon into every extract route. Text extraction does not render pages. That option is rejected.

With the same canvas block, assigning `globalThis.DOMMatrix` from `@napi-rs/canvas/geometry.js` before `import("pdf-parse")` extracts the repo fixtures. `getText` does not construct `ImageData` or `Path2D`. Image extraction still asks `NodeCanvasFactory` for Skia and stays in the existing try/catch.

| Fixture | Chars | Pages | ms |
| --- | --- | --- | --- |
| `tests/fixtures/wiki-samples/it-password-reset-doc.pdf` | 516 | 1 | 41 |
| `tests/fixtures/wiki-samples/chenoa-deck.pdf` | 272 | 3 | 3 |
| `tests/fixtures/wiki-samples/rate-sheet.pdf` | 251 | 1 | 3 |
| `tests/fixtures/wiki-import-cid-text.pdf` | 2140 | 2 | 14 |

The password-reset sample starts `IT Support: Password Reset Guide`. On Node, pdf.js disables the worker thread (`PDFWorker` sets `#isWorkerDisabled` for `isNodeJS`) and runs a fake worker in the same realm, so a `globalThis.DOMMatrix` set before the import is visible to both `pdf.mjs` and `pdf.worker.mjs`.

## Design

### Extractor

Vendor `geometry.js` as `lib/pdf-dom-matrix.cjs` (MIT, Jarek Foksa geometry-polyfill, the same file `@napi-rs/canvas` 0.1.80 already ships). The file starts with both permission notices: geometry-polyfill Copyright (c) 2018 Jarek Foksa, and `@napi-rs/canvas` Copyright (c) 2020 lynweklm@gmail.com. `lib/wiki-extract.ts` assigns `globalThis.DOMMatrix` from that module when the global is missing, and only then calls `import("pdf-parse")`.

No new dependency. `pnpm audit --prod` stays on the current tree. No Skia binary is required for text. Where the darwin or linux binary does load (local Node, CI ubuntu), `getImage` still runs and the existing PDF import tests keep their images. Where it does not load, image extraction logs and continues, which it already does.

`pdf-parse` stays in `serverExternalPackages`. The vendored file is application source, so the server bundle contains the polyfill without a trace rule.

### Worker file

A preview of `3af1365` (`dpl_4bwDAnb6DmyLEo8S78sqCapB9FvL`) got past `DOMMatrix` and then `GET /api/wiki/extract/selftest` returned HTTP 500:

```text
Setting up fake worker failed: "Cannot find module '/var/task/node_modules/.pnpm/pdfjs-dist@5.4.296/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs' imported from /var/task/node_modules/.pnpm/pdfjs-dist@5.4.296/node_modules/pdfjs-dist/legacy/build/pdf.mjs".
```

On Node, `PDFWorker` disables the worker thread and `import()`s `GlobalWorkerOptions.workerSrc`. The pdf.js static block sets that to `./pdf.worker.mjs`, resolved next to `pdf.mjs`. The specifier is a variable, so the file tracer does not follow it. `next start` from the repo root still has the full `node_modules`, which is why the local smoke passed.

`outputFileTracingIncludes` adds `./node_modules/.pnpm/pdfjs-dist@*/node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs` for every server route that imports `lib/wiki-extract` (`lib/wiki-pdf-trace.mjs`):

- `/api/wiki/assets/[assetId]`
- `/api/wiki/upload`
- `/api/wiki/extract/selftest` (also the password-reset fixture)
- `/api/wiki/import`
- `/api/wiki/reindex`
- `/api/wiki/chat`
- `/settings/[section]` (Settings → Milo index calls `runMiloKnowledgeIndexAction`, which extracts storage files)

Turbopack matches those keys against the page name `app/api/wiki/chat/route` (and `app/settings/[section]/page`). The glob is unanchored, so a key of `/api/wiki/chat` also matches `app/api/wiki/chat/flag/route` and the other chat child routes. `outputFileTracingExcludes` only skips modules while walking the graph. It does not remove a file an include added. The key therefore includes the `/route` or `/page` suffix, which the child routes do not contain. `[` `]` are escaped because that glob treats brackets as a character class.

`getText` does not set `cMapUrl` or `standardFontDataUrl`. Those URLs appear only in commented screenshot code in `pdf-parse`. Cmaps and standard fonts are not loaded, so they are not included. `import "pdf-parse/worker"` is not used: `dist/worker/esm/index.js` imports `@napi-rs/canvas` before it can point at a worker. `PDFParse.setWorker` would still need the file on disk. The file the preview could not import is the one beside `pdf.mjs`, which is the file this include copies.

### Failures are visible

`indexKnowledgeSource` writes `error_message` only when the caller passes `errorMessage`. `undefined` leaves the stored value alone. `null` clears it. A string stores a single line, clipped to 300 characters.

`indexWikiAsset` gains `extractError?: string | null`:

- Non-empty `extracted_text` clears `error_message`.
- A string and empty text stores that message. `status` stays `active`, so the filename fallback remains searchable.
- Omitted, and empty text, leaves `error_message` unchanged. `POST /api/wiki/reindex` and Settings → Milo reindex do not re-download PDFs, so they must not wipe a recorded failure.

Upload and a first `POST /api/wiki/assets/[assetId]` `action: "extract"` pass the clipped error into `indexWikiAsset`. The extract action indexes after it saves text, which it does not do today, so the route that fails in production updates the knowledge row. The filename metadata is still the chunk body when text is empty. If that asset already has extracted text, a throw or an empty parse does not clear `wiki_assets.extracted_text` and does not reindex, so the existing chunks stay. The response is HTTP 500. The editor still calls `index` afterwards; that omits `extractError`, and a matching content hash keeps the chunks.

No new column. `knowledge_sources.error_message` is already nullable text. `wiki_assets` does not get a twin column: Milo reads `knowledge_sources`, and every asset `select(...)` list would have to grow for a field the index row already holds. There is no migration. `supabase/migrations/202612040004_knowledge_source_extract_error.sql` is intentionally not added. `deploy.yml` `supabase db push` on merge therefore has nothing new from this branch.

### Built-output smoke

`scripts/block-canvas.cjs` rejects `require("@napi-rs/canvas")`. `scripts/check-wiki-extract-trace.mjs` reads the built `.nft.json` files. It fails if any extract route above is missing, if that trace omits `pdf.worker.mjs`, if the self-test trace omits `it-password-reset-doc.pdf`, if any other server trace lists `pdf.worker.mjs`, or if any other server trace lists `legacy/build/pdf.mjs` without the worker. `scripts/smoke-wiki-extract.mjs` runs that check before it starts the server, then:

1. Starts `next start` on port 35442 with `NODE_OPTIONS=--require scripts/block-canvas.cjs` and `CRON_SECRET=smoke-cron-secret`.
2. `GET /api/wiki/extract/selftest` with that bearer.
3. Asserts `ok`, `chars >= 400`, `pages >= 1`, `ms < 5000`, and `preview` contains `Password Reset`.
4. Stops the server. The `next start` process is its own process group. The script sends `SIGTERM`, waits, then `SIGKILL`, and exits with the result. Each poll aborts after 15 seconds so a stalled socket cannot sit past the 90 second deadline. The server is started with `VERCEL_ENV=production` so the bearer path is the one under test.

The Build job in `.github/workflows/test.yml` runs `node scripts/check-wiki-extract-trace.mjs` and then the smoke script after `pnpm build`. Ports 3000–3003 are not used.

Vitest covers `extractWikiDocumentText` on `it-password-reset-doc.pdf` (phrase `When to use this guide`) and the `error_message` clear/set behavior. Those tests do not call OpenAI.

### Preview self-test

`GET /api/wiki/extract/selftest` reads the same fixture and returns `{ ok, chars, pages, ms, extractor, preview }`. `preview` is at most 80 characters. `extractor` is `pdf-parse`. No other file contents.

Auth depends on `VERCEL_ENV`:

- `preview`: the request is unauthenticated. Vercel Authentication already fronts preview deployments. The handler does not open Supabase and does not read user data.
- `production`, and a local process where `VERCEL_ENV` is unset: `Authorization: Bearer <CRON_SECRET>`, compared with `timingSafeEqual`. A missing secret or a length mismatch is not a match. Or a signed-in user with `wiki.manage`, the same non-beta code the wiki admin actions use. The session helpers are imported only on this branch, so a preview request never evaluates the Supabase client.

The cron path and the preview path do not open Supabase. The route does not mention `beta.1`. `outputFileTracingIncludes` for `/api/wiki/extract/selftest` includes `./tests/fixtures/wiki-samples/it-password-reset-doc.pdf` and the pdf.js worker. The handler looks for that path from `process.cwd()` and from the module URL, walking parent directories, and otherwise uses an embedded copy of the same PDF.

### Re-extract after deploy

`scripts/reindex-wiki-pdfs.ts` is the operator command. It is not an HTTP route. It exits unless `CANOPY_REINDEX_WIKI_PDFS=1`, then uses `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` from the environment (it does not load `.env.local` by itself).

For each active `wiki_assets` document that is a PDF, ordered by `created_at`, `id`, in pages of 1000:

1. Download the object with the service role.
2. Extract text. An empty parse of a row that already has text is a failure and stops here.
3. Update `extracted_text`.
4. `indexWikiAsset`, which deletes and reinserts that source's chunks when the content hash changes. A row that already has text is not indexed when this step throws.

Re-running is safe. A source whose text did not change keeps its chunks. Success clears `error_message`. A thrown extract, or a parse that returns no text, leaves a row that already has text untouched, including its chunks. A thrown extract on a row with no stored text stores the clipped message and still indexes the filename line. An index write that throws after the text was saved does not replace those chunks with the filename line, and a second failure does not abort the rest of the pool. Archived assets are not selected.

This session does not run the script against any database.

`POST /api/wiki/reindex` stays a reindex of stored `extracted_text`. It does not re-download PDFs.

Time and embeddings for the 195 production PDFs, after the code is deployed: the fixture parsed in 41 ms with canvas blocked. Allowing 1–2 s per file for storage download plus parse is about 3–7 minutes at a concurrency of 4. Embeddings use `OPENAI_EMBEDDING_MODEL` or the default `text-embedding-3-small` (`lib/ai/provider.ts`) at OpenAI's published $0.02 per 1M input tokens (checked 4 Dec 2026). Chunks are about 1,800 characters (`chunkKnowledgeText`). A 20-page PDF is on the order of 8–15 chunks. 195 such files are roughly 0.5–1.5M tokens, about $0.01–$0.03. A 100-page average is still under about $0.20. Blank `OPENAI_API_KEY` skips embeddings and still writes chunks (`createEmbeddingsIfConfigured`). Keyword search works without vectors; semantic search needs the embeddings.

## Tests and measurements

Targets:

| Check | Target |
| --- | --- |
| Canvas blocked, before the polyfill | `ReferenceError: DOMMatrix is not defined` while loading `pdf-parse` |
| `it-password-reset-doc.pdf` | `chars >= 400`, text contains `Password Reset` and `When to use this guide`, under 2 s |
| `chenoa-deck.pdf`, `rate-sheet.pdf` | Non-empty text |
| Built self-test with canvas blocked | `ok: true`, `chars >= 400`, `pages >= 1`, `ms < 5000`, preview contains `Password Reset` |
| Built traces for the extract routes | Each lists `pdf.worker.mjs`. The self-test also lists the fixture. No other trace lists the worker |
| Asset trace before the fix | No `@napi-rs/canvas` and no linux Skia binary |
| `pnpm audit --prod` | Clean, same ignore list as today |

Record the after numbers in `docs/wiki-pdf-extract/MEASUREMENTS.md`.

`corepack pnpm lint`, `typecheck`, `test`, and `build` must pass. No `supabase/functions` edit, so `test:functions` is not required. No SQL, so the DB suite is unchanged.

## What happens on merge

Vercel deploys the app. New uploads and the extract action index PDF body text. The alerts cron and the rest of the schema are unchanged. `deploy.yml` applies migrations on merge to `main`; this branch adds none.

After deploy, an operator runs `scripts/reindex-wiki-pdfs.ts` with `CANOPY_REINDEX_WIKI_PDFS=1` and the production service role. That backfills the 195 PDFs. It is not part of the deploy workflow.

The parent checks a Vercel preview with `GET /api/wiki/extract/selftest` and no bearer. `CRON_SECRET` is not set on that preview. Production still requires the bearer or a `wiki.manage` session. This session does not push or deploy.

## Rollback

- Revert the PR. Extraction throws on `DOMMatrix` again, handlers keep the filename fallback, and new indexes go back to filename-only chunks.
- No column was added. Nothing to drop.
- Chunks are per source. Running the reindex script again, or `POST /api/wiki/reindex` after a revert, rebuilds whatever the extractor returns. Reverting does not by itself restore the previous chunk text until something indexes the source again.
