# Wiki autosave measurements

Measured on 4 Dec 2026 against a throwaway Postgres container, then removed. Image `public.ecr.aws/supabase/postgres:15.8.1.085`, host port **55447**, database `postgres`, role `postgres`. Not `canopy-hub-sync` and not staging or production.

The timer is `clock_timestamp()` around one SQL call inside a single session. That is the database work, not a Next.js server-action HTTP round trip. A typical page is one paragraph (`octet_length` of the blocks JSON: 86). The large page is one paragraph whose text is 200,000 `a` characters (blocks JSON: 200,038 bytes). Each figure is 40 calls after the schema and `202612040007_wiki_autosave.sql` were applied. The old path is an insert into `wiki_page_revisions` plus an update of `current_revision_id`, with no `indexWikiPage` call. Autosave calls `public.autosave_wiki_page` as a user who has `wiki.manage`.

| Path | n | p50 (ms) | p95 (ms) | min | avg | max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Autosave, coalesce, typical | 40 | 0.055 | 0.132 | 0.044 | 0.081 | 0.687 |
| Autosave, new revision, typical | 40 | 0.037 | 0.051 | 0.035 | 0.041 | 0.136 |
| Old insert + pointer, typical | 40 | 0.026 | 0.044 | 0.025 | 0.034 | 0.230 |
| Autosave, coalesce, ~200 KB | 40 | 1.264 | 1.496 | 1.141 | 1.286 | 1.542 |
| Autosave, new revision, ~200 KB | 40 | 1.125 | 1.345 | 1.079 | 1.169 | 1.438 |
| Old insert + pointer, ~200 KB | 40 | 0.836 | 0.902 | 0.774 | 0.838 | 0.923 |

Coalesce is a little slower than a fresh insert because it rewrites the current revision and bumps `content_version` in SQL. The old path skips the permission check, the reference lookup, and the coalesce decision, so it is the fastest of the three. All of these are well under the 1.6 second debounce. Readers waiting on a typical page are waiting on that debounce plus one app round trip, not on the database. `revalidatePath("/wiki", "layout")` runs on every successful autosave, so the next request from a non-editor sees the saved body. Typical delay after typing stops: under about 3 seconds.

## Revisions in a typing session

| Session | Revisions |
| --- | ---: |
| 20 old saves (one row per click) | 20 |
| 20 autosaves, one editor session, inside 10 minutes of `created_at` | 1 |
| Same session, then one save after `created_at` was set 10 minutes and 1 second in the past | 2 |
| 40 autosaves with a new session id each call | 40 |
| 41 autosaves, same session (1 insert + 40 in-place updates) | 1 |

A continuous session still cuts a new row once the current revision is 10 minutes old, because the window is `created_at`, not the last keystroke.

## Milo index calls

`public.autosave_wiki_page` does not call `indexWikiPage`. A simulated 20-save session makes **0** index calls from the save path. The previous Save button called `indexWikiPage` once per click, so the same 20 clicks made 20 index calls.

During a long edit, the browser posts to `/api/wiki/autosave/reindex` every 5 minutes (`reason: "interval"`) and once when the session ends. Interval indexing is skipped when `knowledge_indexed_at` is less than 5 minutes old, or when `indexed_content_version` already matches. Session end ignores the 5-minute throttle and still skips when the indexed version matches. A 10-minute session that keeps changing the page therefore embeds at 5 minutes and at 10 minutes, and embeds again on the way out only if the version moved after that last interval. That is at most 3 `indexWikiPage` calls, against 20 for a save every 30 seconds.

Abandoned tabs are picked up by `/api/wiki/autosave/reindex-stale` on a 15-minute cron. The list only includes pages whose `updated_at` is at least 2 minutes old, and each run indexes at most 20 pages. Max staleness for Milo after a crashed tab is about 20 minutes (15-minute schedule, plus the 2-minute idle gap, plus a bit of schedule slack) once the job gate and a cron secret are set. Until then the route returns 403 or 401 and a crashed tab stays unindexed until someone runs Run Milo Index or opens the page and leaves it cleanly. Clean exits still index from the session-end request. Index stamps do not move `wiki_nodes.updated_at`.

Wiki alerts are unchanged. Autosave does not call `scanWikiAlerts`. `vercel.json` keeps the release/2.2.5 alert crons (`30 14 * * *` and `30 15 * * *`) and adds the 15-minute reindex cron.

## HTTP round trip

Measured on 4 Dec 2026 against `next start` on `127.0.0.1:3007` after a production build whose inlined `NEXT_PUBLIC_SUPABASE_URL` was `http://127.0.0.1:55448` (anon key `stub-anon-key`). `WIKI_AUTOSAVE_SCREENSHOTS` was unset. A local stub on port **55448** answered `GET /auth/v1/user`, `GET /rest/v1/permissions`, `HEAD /rest/v1/user_permissions` (`Content-Range: */1`, no body), and `POST /rest/v1/rpc/autosave_wiki_page` immediately. The client posted `/api/wiki/autosave` with `content-type: application/json`, `origin: http://127.0.0.1:3007`, and a base64url `sb-127-auth-token` cookie. Each figure is 30 calls after 3 warmup calls. The timer is `performance.now()` around the fetch, including the response body.

| Path | n | p50 (ms) | p95 (ms) | min | avg | max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| HTTP autosave, typical paragraph | 30 | 2.4 | 6.3 | 2.1 | 3.0 | 6.6 |
| HTTP autosave, ~200 KB paragraph | 30 | 4.1 | 6.7 | 3.7 | 4.4 | 7.0 |

This is app-server time: the route, the permission reads, `revalidatePath("/wiki", "layout")`, and a stub that returns at once. It does not include a browser, a wide-area network, GoTrue, or hosted Supabase. A real save adds those. The request did not set `reindex`, so this number does not include `indexWikiPage`. The Postgres figures above stay the database part of the same save.

Reproduce with `node scripts/measure-wiki-autosave-http.mjs` while that stub build is serving port 3007. The script starts the stub. Do not point it at staging or production.
