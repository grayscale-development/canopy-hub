import { readFileSync } from "node:fs"
import path from "node:path"

import { createClient, type SupabaseClient } from "@supabase/supabase-js"

import {
  assertSafeTarget,
  compareCounts,
  formatPlan,
  parseCsv,
  parseSeedArgs,
  planSeed,
  resolveTarget,
  selectSeedRows,
  type DeptCountsFile,
  type DirectoryDepartment,
  type ExistingItem,
  type SeedInsert,
  type SeedUpdate,
} from "../lib/wiki-move-seed"
import { STAGING_PROJECT_REF } from "../lib/wiki-move"

const CHUNK = 100

function loadEnvFile(filePath: string) {
  if (!readFileExists(filePath)) return
  for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^"|"$/g, "")
    }
  }
}

function readFileExists(filePath: string) {
  try {
    readFileSync(filePath)
    return true
  } catch {
    return false
  }
}

export { parseSeedArgs as parseArgs }

async function fetchPages<T>(
  load: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
) {
  const pageSize = 1000
  const rows: T[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await load(from, from + pageSize - 1)
    if (error) throw new Error(error.message)
    rows.push(...(data ?? []))
    if ((data ?? []).length < pageSize) break
  }
  return rows
}

async function fetchDepartments(client: SupabaseClient) {
  return fetchPages<DirectoryDepartment>((from, to) =>
    client
      .from("support_directory_sections")
      .select("id,title")
      .eq("kind", "department")
      .range(from, to)
  )
}

async function fetchExisting(client: SupabaseClient) {
  return fetchPages<ExistingItem>((from, to) =>
    client
      .from("wiki_move_items")
      .select(
        "source_key,title,url,department_id,department_title_snapshot,seed_department_id,department_source,status,needs_recheck,missing_from_crawl"
      )
      .range(from, to)
  )
}

async function writeChunks<T extends Record<string, unknown>>(
  rows: T[],
  write: (chunk: T[]) => Promise<void>
) {
  for (let index = 0; index < rows.length; index += CHUNK) {
    await write(rows.slice(index, index + CHUNK))
  }
}

async function applyPlan(
  client: SupabaseClient,
  inserts: SeedInsert[],
  updates: SeedUpdate[],
  missingKeys: string[]
) {
  await writeChunks(
    inserts as unknown as Record<string, unknown>[],
    async (chunk) => {
      const { error } = await client.from("wiki_move_items").insert(chunk)
      if (error) throw new Error(error.message)
    }
  )
  await writeChunks(
    updates as unknown as Record<string, unknown>[],
    async (chunk) => {
      const { error } = await client
        .from("wiki_move_items")
        .upsert(chunk, { onConflict: "source_key" })
      if (error) throw new Error(error.message)
    }
  )
  await writeChunks(
    missingKeys.map((source_key) => ({ source_key })),
    async (chunk) => {
      const { error } = await client
        .from("wiki_move_items")
        .update({ missing_from_crawl: true })
        .in(
          "source_key",
          chunk.map((row) => row.source_key)
        )
      if (error) throw new Error(error.message)
    }
  )
}

async function main() {
  const options = parseSeedArgs(process.argv.slice(2))
  if (options.env === "local") {
    loadEnvFile(path.resolve(process.cwd(), ".env.test.local"))
    loadEnvFile(path.resolve(process.cwd(), ".env.local"))
  }
  if (options.env === "prod") {
    loadEnvFile(path.resolve(process.cwd(), ".env"))
    loadEnvFile(path.resolve(process.cwd(), ".env.production.local"))
  }
  const target = resolveTarget(options.env, process.env)
  assertSafeTarget(target)
  if (options.env === "prod") {
    console.log("Target project: canopy-hub-prod.")
    console.log("Confirmed production. Dry run unless --apply is also set.")
  } else if (options.env === "staging") {
    console.log(`Target project ref: ${STAGING_PROJECT_REF}`)
    console.log("Confirmed staging project, not production.")
  } else {
    console.log("Target: local Supabase (127.0.0.1 / localhost).")
  }

  const csvPath = path.resolve(process.cwd(), options.csv)
  const rows = selectSeedRows(parseCsv(readFileSync(csvPath, "utf8")))
  const client = createClient(target.url, target.key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const departments = await fetchDepartments(client)
  const existing = await fetchExisting(client)
  const plan = planSeed({ rows, existing, departments })
  let expected: DeptCountsFile | null = null
  const countsPath = path.resolve(process.cwd(), options.counts)
  if (readFileExists(countsPath)) {
    expected = JSON.parse(readFileSync(countsPath, "utf8")) as DeptCountsFile
  }
  const mismatches = expected ? compareCounts(plan, expected) : []
  console.log(options.apply ? "Applying seed" : "Dry run (no writes)")
  console.log(formatPlan(plan, mismatches))
  if (mismatches.length) {
    throw new Error("Seed counts do not match dept_counts_v2.json.")
  }
  if (!options.apply) return
  const started = Date.now()
  await applyPlan(client, plan.inserts, plan.updates, plan.missingKeys)
  console.log(`Apply finished in ${Date.now() - started}ms`)
}

const isDirectRun = process.argv[1]?.endsWith("wiki-move-seed.ts")

if (isDirectRun) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    console.error(message)
    process.exitCode = 1
  })
}
