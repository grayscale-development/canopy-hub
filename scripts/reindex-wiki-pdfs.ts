import { createClient } from "@supabase/supabase-js"

import { reindexWikiPdfs } from "../lib/wiki-pdf-reindex"
import type { SupabaseWikiClient } from "../lib/wiki"

// Re-extract every wiki PDF and rebuild its Milo chunks.
// Refuses to run unless CANOPY_REINDEX_WIKI_PDFS=1.
// Does not load .env.local. Export NEXT_PUBLIC_SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY in the shell, then:
//   node --import tsx --import ./scripts/shims/register-server-only.mjs scripts/reindex-wiki-pdfs.ts
// Do not point this at a database you did not mean to rewrite.

if (process.env.CANOPY_REINDEX_WIKI_PDFS !== "1") {
  console.error(
    "Refusing to run. Set CANOPY_REINDEX_WIKI_PDFS=1 to re-extract wiki PDFs."
  )
  process.exit(1)
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_ROLE_KEY
if (!url || !key) {
  console.error(
    "Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY."
  )
  process.exit(1)
}

const supabase = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
})

const result = await reindexWikiPdfs(supabase as unknown as SupabaseWikiClient)
console.log(JSON.stringify(result))
