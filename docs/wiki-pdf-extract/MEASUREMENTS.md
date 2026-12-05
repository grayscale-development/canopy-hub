# Wiki PDF extraction measurements

Measured 2026-12-04 on this worktree, Node v22.23.4, Next.js 16.4.6, `pdf-parse` 2.4.5. No production or staging database was queried for these numbers. The production failure and the 195 filename-only rows are the read-only evidence that opened the task.

## Before

Blocking `require("@napi-rs/canvas")` and then importing `pdf-parse`, with no `DOMMatrix` polyfill, prints the canvas warning and throws:

`ReferenceError: DOMMatrix is not defined`

That is the same error Vercel logged for external module `pdf-parse-e937620d5720ba7a` on `/api/wiki/assets/[assetId]` (first seen 2026-11-04, last seen 2026-12-03 21:09:57Z). The pre-fix server trace for that route contained that exact external hash and no `@napi-rs/canvas` or Skia file. This Mac can extract text only because pnpm installed `@napi-rs/canvas-darwin-arm64`, which the Vercel trace never includes.

Production, from that investigation: all 195 active PDF `knowledge_sources` rows (`source_type = wiki_asset`) had one chunk, and that chunk was only the filename line. `wiki_assets.extracted_text` was empty for all 195.

## After

The shipping extractor sets the vendored `DOMMatrix` only when the global is missing, then calls `pdf-parse`. Canvas was blocked for every row below. `getImage` still asks for Skia, logs, and continues, so `images` is 0 on this path. Warm timings are the second parse, after `pdf-parse` has loaded. Text length is `extracted.text.trim()`.

| Fixture | Bytes | Chars | Pages | Images | Warm ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| `tests/fixtures/wiki-samples/it-password-reset-doc.pdf` | 54540 | 502 | 1 | 0 | 14 |
| `tests/fixtures/wiki-samples/chenoa-deck.pdf` | 26272 | 230 | 3 | 0 | 6 |
| `tests/fixtures/wiki-samples/rate-sheet.pdf` | 26027 | 237 | 1 | 0 | 4 |
| `tests/fixtures/wiki-import-cid-text.pdf` | 80815 | 2112 | 2 | 0 | 28 |

The password-reset text starts `IT Support: Password Reset Guide` and contains `When to use this guide`. Chenoa starts `Chenoa Fund Overview`. The rate sheet starts `Product Rate Points Min FICO`.

Built output, `pnpm build` then `node scripts/smoke-wiki-extract.mjs` (`next start` on port 35442, canvas blocked, `GET /api/wiki/extract/selftest` with the smoke bearer):

| Field | Value |
| --- | --- |
| status | 200 |
| ok | true |
| chars | 502 |
| pages | 1 |
| ms | 79 |
| extractor | `pdf-parse` |
| preview | `IT Support: Password Reset Guide` … length ≤ 80, contains `Password Reset` |

The post-fix trace still names external module `pdf-parse-e937620d5720ba7a`. Across `.next/server/**/*.nft.json` there are 0 files mentioning `@napi-rs/canvas` or `skia`. The self-test trace includes `it-password-reset-doc.pdf`. The polyfill is bundled into `server/chunks/lib_1jubpya2-__o_._.js` (that chunk contains `DOMMatrix`), and the self-test route requires that chunk. `pnpm audit --prod` reported no known vulnerabilities. No dependency was added.

## Checks

| Command | Result |
| --- | --- |
| `pnpm lint` | Exit 0. 0 errors, 16 warnings, all in files this change did not touch. |
| `pnpm typecheck` | Exit 0 |
| `pnpm test` | 125 files, 856 tests, all passed |
| `pnpm build` | Exit 0. Route list includes `/api/wiki/extract/selftest`. |
| `node scripts/smoke-wiki-extract.mjs` | Exit 0. Numbers in the table above. |
| `pnpm audit --prod` | No known vulnerabilities found |
| Reindex script without `CANOPY_REINDEX_WIKI_PDFS=1` | Exit 1: `Refusing to run.` No Supabase client was created. |

`pnpm test:functions` was not run. `supabase/functions` was not edited.

## Second review

Re-ran on 2026-12-04 after the review fixes. Extraction of the password-reset fixture is unchanged: 502 characters, 1 page. The built self-test, with `VERCEL_ENV=production` and the smoke bearer, returned `ms` 79. Preview mode is covered by vitest, not by this smoke process.

| Command | Result |
| --- | --- |
| `pnpm lint` | Exit 0. 0 errors, 16 warnings, all in files this change did not touch. |
| `pnpm typecheck` | Exit 0 |
| `pnpm test` | 128 files, 869 tests, all passed |
| `pnpm build` | Exit 0. Route list includes `/api/wiki/extract/selftest`. |
| `node scripts/smoke-wiki-extract.mjs` | Exit 0. `chars` 502, `pages` 1, `ms` 79, preview starts `IT Support: Password Reset Guide`. |

`pnpm test:functions` was not run. No function file changed.

## Worker trace

Re-ran on 2026-12-04 after tracing `pdf.worker.mjs` into the extract functions. A preview of `3af1365` (`dpl_4bwDAnb6DmyLEo8S78sqCapB9FvL`) returned HTTP 500 because the function trace omitted `legacy/build/pdf.worker.mjs`. The built traces now list that file on exactly these seven routes: `/api/wiki/assets/[assetId]`, `/api/wiki/chat`, `/api/wiki/extract/selftest`, `/api/wiki/import`, `/api/wiki/reindex`, `/api/wiki/upload`, and `/settings/[section]`. The self-test trace also lists `it-password-reset-doc.pdf`. Chat card-action, flag, rating, and stop do not list the worker. No trace lists `@napi-rs/canvas` or Skia.

| Command | Result |
| --- | --- |
| `pnpm lint` | Exit 0. 0 errors, 16 warnings, all in files this change did not touch. |
| `pnpm typecheck` | Exit 0 |
| `pnpm test` | 128 files, 870 tests, all passed |
| `pnpm build` | Exit 0. Route list includes `/api/wiki/extract/selftest`. |
| `node scripts/check-wiki-extract-trace.mjs` | Exit 0. `wiki extract traces ok (7 routes list pdf.worker.mjs).` |
| `node scripts/smoke-wiki-extract.mjs` | Exit 0. `chars` 502, `pages` 1, `ms` 79, preview starts `IT Support: Password Reset Guide`. |

`pnpm test:functions` was not run. No function file changed.

## Backfill estimate

Not run. From the fixture: a warm parse is a few tens of milliseconds, and the built self-test spent 78 ms inside extraction. Allowing 1–2 seconds per file for a storage download plus parse is about 3–7 minutes for 195 PDFs at concurrency 4. Embeddings stay on `text-embedding-3-small` at $0.02 per 1M input tokens (OpenAI price checked 2026-12-04). A 20-page average is roughly 0.5–1.5M tokens, about $0.01–$0.03. A 100-page average is still under about $0.20. Keyword search works with no vectors.
