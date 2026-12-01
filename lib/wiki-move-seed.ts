import {
  isAllowedWikiMoveUrl,
  PRODUCTION_PROJECT_REF,
  STAGING_PROJECT_REF,
  WIKI_MOVE_CSV_SOURCE,
  type WikiMoveSource,
} from "./wiki-move"

export type WikiMoveEnv = "local" | "staging" | "prod"

export type SeedCliOptions = {
  env: WikiMoveEnv
  apply: boolean
  confirm: boolean
  csv: string
  counts: string
}

export const DEFAULT_SEED_CSV = "scripts/wiki-move-data/item-departments-v2.csv"
export const DEFAULT_SEED_COUNTS = "scripts/wiki-move-data/dept_counts_v2.json"

export function parseSeedArgs(argv: string[]): SeedCliOptions {
  const args = [...argv]
  let env: string | undefined
  let apply = false
  let confirm = false
  let csv = DEFAULT_SEED_CSV
  let counts = DEFAULT_SEED_COUNTS
  while (args.length) {
    const arg = args.shift()
    if (arg === "--apply") apply = true
    else if (arg === "--confirm") confirm = true
    else if (arg === "--env") env = args.shift()
    else if (arg === "--csv") csv = args.shift() ?? csv
    else if (arg === "--counts") counts = args.shift() ?? counts
    else {
      throw new Error(
        `Invalid argument: ${arg}. Usage: wiki-move-seed.ts --env local|staging|prod [--apply] [--confirm] [--csv path] [--counts path]`
      )
    }
  }
  if (env === "prod") {
    if (!confirm) {
      throw new Error(
        "Refusing to run against production without --env prod --confirm."
      )
    }
    return { env, apply, confirm, csv, counts }
  }
  if (env !== "local" && env !== "staging") {
    throw new Error(
      "Refusing to run: --env local|staging|prod is required. Production also needs --confirm."
    )
  }
  return { env, apply, confirm, csv, counts }
}

export type UnreadableFlag = "no_access" | "not_crawled" | null

export type CsvRow = Record<string, string>

export type SeedRow = {
  source_key: string
  source: WikiMoveSource
  title: string
  url: string
  item_type: string
  folder_path: string | null
  folder_id: string | null
  area: string | null
  old_pages: string[]
  old_page_urls: string[]
  unreadable: UnreadableFlag
  note: string | null
  department: string
}

export type DirectoryDepartment = { id: string; title: string }

export type ExistingItem = {
  source_key: string
  title: string
  url: string
  department_id: string | null
  department_title_snapshot: string | null
  seed_department_id: string | null
  department_source: "seed" | "manual"
  status: "todo" | "moved" | "not_needed"
  needs_recheck: boolean
  missing_from_crawl: boolean
}

type SeedFields = {
  source_key: string
  source: WikiMoveSource
  title: string
  url: string
  item_type: string
  folder_path: string | null
  folder_id: string | null
  area: string | null
  old_pages: string[]
  old_page_urls: string[]
  unreadable: UnreadableFlag
  note: string | null
  seed_department_id: string | null
  seen_in_crawl_at: string
  missing_from_crawl: boolean
}

export type SeedInsert = SeedFields & {
  department_id: string | null
  department_title_snapshot: string | null
  department_source: "seed"
  status: "todo"
  version: number
  needs_recheck: boolean
}

export type SeedUpdate = SeedFields & {
  department_id: string | null
  department_title_snapshot: string | null
  needs_recheck: boolean
}

export type SeedPlan = {
  inserts: SeedInsert[]
  updates: SeedUpdate[]
  missingKeys: string[]
  recheckKeys: string[]
  unreadable: number
  byDepartment: Record<string, { items: number; unreadable: number }>
  bySource: Record<WikiMoveSource, { items: number; unreadable: number }>
}

const FOLDER_ID_RE = /\/folders\/([^/?#]+)/

export function parseCsv(text: string): CsvRow[] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let i = 0
  let inQuotes = false
  const source = text.replace(/^\uFEFF/, "")
  while (i < source.length) {
    const char = source[i]
    if (inQuotes) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          field += '"'
          i += 2
          continue
        }
        inQuotes = false
        i += 1
        continue
      }
      field += char
      i += 1
      continue
    }
    if (char === '"') {
      inQuotes = true
      i += 1
      continue
    }
    if (char === ",") {
      row.push(field)
      field = ""
      i += 1
      continue
    }
    if (char === "\n" || char === "\r") {
      if (char === "\r" && source[i + 1] === "\n") i += 1
      row.push(field)
      field = ""
      if (row.some((value) => value !== "")) rows.push(row)
      row = []
      i += 1
      continue
    }
    field += char
    i += 1
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field)
    if (row.some((value) => value !== "")) rows.push(row)
  }
  if (rows.length === 0) return []
  const headers = rows[0].map((header) => header.trim())
  return rows.slice(1).map((values) => {
    const record: CsvRow = {}
    for (const [index, header] of headers.entries()) {
      record[header] = values[index] ?? ""
    }
    return record
  })
}

export function parseCounted(counted: string): {
  include: boolean
  unreadable: UnreadableFlag
} {
  if (counted === "yes") return { include: true, unreadable: null }
  if (counted.startsWith("no-access folder")) {
    return { include: true, unreadable: "no_access" }
  }
  if (counted.startsWith("folder not crawled")) {
    return { include: true, unreadable: "not_crawled" }
  }
  return { include: false, unreadable: null }
}

function emptyToNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? ""
  return trimmed.length ? trimmed : null
}

function splitAlsoOn(value: string | undefined): string[] {
  if (!value?.trim()) return []
  return value
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
}

function folderIdFor(row: CsvRow, itemType: string): string | null {
  if (itemType === "folder") {
    const fromUrl = row.url?.match(FOLDER_ID_RE)?.[1]
    return fromUrl || emptyToNull(row.source_key)
  }
  return null
}

export function selectSeedRows(rows: CsvRow[]): SeedRow[] {
  const selected: SeedRow[] = []
  const badUrls: string[] = []
  const badSources = new Set<string>()
  const missingKeys: string[] = []

  for (const row of rows) {
    const counted = parseCounted(row.counted ?? "")
    if (!counted.include) continue
    const sourceKey = emptyToNull(row.source_key)
    if (!sourceKey) {
      missingKeys.push(row.title || "(missing source_key)")
      continue
    }
    const source = WIKI_MOVE_CSV_SOURCE[row.source ?? ""]
    if (!source) {
      badSources.add(row.source || "(empty source)")
      continue
    }
    const url = row.url?.trim() ?? ""
    if (!isAllowedWikiMoveUrl(url)) {
      badUrls.push(`${sourceKey}: ${url}`)
      continue
    }
    const itemType = emptyToNull(row.item_type) ?? "file"
    const oldPage = emptyToNull(row.old_page)
    const alsoOn = splitAlsoOn(row.also_on)
    const oldPages = [
      ...new Set([oldPage, ...alsoOn].filter(Boolean)),
    ] as string[]
    selected.push({
      source_key: sourceKey,
      source,
      title: emptyToNull(row.title) ?? sourceKey,
      url,
      item_type: itemType,
      folder_path: emptyToNull(row.folder_path),
      folder_id: folderIdFor(row, itemType),
      area: emptyToNull(row.section) ?? oldPage,
      old_pages: oldPages,
      old_page_urls: [],
      unreadable: counted.unreadable,
      note: emptyToNull(row.note),
      department: emptyToNull(row.department) ?? "Unassigned",
    })
  }

  if (missingKeys.length) {
    throw new Error(
      `CSV rows missing source_key: ${missingKeys.slice(0, 20).join(", ")}`
    )
  }
  if (badSources.size) {
    throw new Error(
      `Unknown CSV source value(s): ${[...badSources].sort().join(", ")}`
    )
  }
  if (badUrls.length) {
    throw new Error(
      `URL allowlist rejected ${badUrls.length} row(s): ${badUrls.slice(0, 10).join("; ")}`
    )
  }
  return selected
}

export function resolveDepartments(
  rows: SeedRow[],
  departments: DirectoryDepartment[]
): Map<string, DirectoryDepartment | null> {
  const byTitle = new Map(
    departments.map((department) => [department.title, department])
  )
  const resolved = new Map<string, DirectoryDepartment | null>()
  const missing = new Set<string>()
  for (const row of rows) {
    if (row.department === "Unassigned") {
      resolved.set(row.department, null)
      continue
    }
    const match = byTitle.get(row.department)
    if (!match) missing.add(row.department)
    else resolved.set(row.department, match)
  }
  if (missing.size) {
    throw new Error(
      `CSV department name(s) have no directory match: ${[...missing].sort().join(", ")}. Refusing to seed as Unassigned.`
    )
  }
  return resolved
}

export function planSeed(args: {
  rows: SeedRow[]
  existing: ExistingItem[]
  departments: DirectoryDepartment[]
  now?: string
}): SeedPlan {
  const now = args.now ?? new Date().toISOString()
  const directory = resolveDepartments(args.rows, args.departments)
  const existingByKey = new Map(
    args.existing.map((item) => [item.source_key, item])
  )
  const inserts: SeedInsert[] = []
  const updates: SeedUpdate[] = []
  const recheckKeys: string[] = []
  const csvKeys = new Set<string>()
  const byDepartment: SeedPlan["byDepartment"] = {}
  const bySource: SeedPlan["bySource"] = {
    training_wiki: { items: 0, unreadable: 0 },
    canva_marketing: { items: 0, unreadable: 0 },
    reverse_wiki: { items: 0, unreadable: 0 },
  }

  for (const row of args.rows) {
    csvKeys.add(row.source_key)
    const mapped = directory.get(row.department) ?? null
    const departmentId = mapped?.id ?? null
    const snapshot = mapped?.title ?? null
    const bucket = byDepartment[row.department] ?? { items: 0, unreadable: 0 }
    if (row.unreadable) bucket.unreadable += 1
    else bucket.items += 1
    byDepartment[row.department] = bucket
    const sourceBucket = bySource[row.source]
    if (row.unreadable) sourceBucket.unreadable += 1
    else sourceBucket.items += 1

    const fields: SeedFields = {
      source_key: row.source_key,
      source: row.source,
      title: row.title,
      url: row.url,
      item_type: row.item_type,
      folder_path: row.folder_path,
      folder_id: row.folder_id,
      area: row.area,
      old_pages: row.old_pages,
      old_page_urls: row.old_page_urls,
      unreadable: row.unreadable,
      note: row.note,
      seed_department_id: departmentId,
      seen_in_crawl_at: now,
      missing_from_crawl: false,
    }

    const current = existingByKey.get(row.source_key)
    if (!current) {
      inserts.push({
        ...fields,
        department_id: departmentId,
        department_title_snapshot: snapshot,
        department_source: "seed",
        status: "todo",
        version: 1,
        needs_recheck: false,
      })
      continue
    }

    const stillOnSeed =
      current.department_source === "seed" &&
      current.department_id === current.seed_department_id
    const titleOrUrlChanged =
      current.title !== row.title || current.url !== row.url
    if (current.status !== "todo" && titleOrUrlChanged) {
      recheckKeys.push(row.source_key)
    }
    const newlyRecheck = current.status !== "todo" && titleOrUrlChanged
    updates.push({
      ...fields,
      department_id: stillOnSeed ? departmentId : current.department_id,
      department_title_snapshot: stillOnSeed
        ? snapshot
        : current.department_title_snapshot,
      needs_recheck: current.needs_recheck || newlyRecheck,
    })
  }

  const missingKeys = args.existing
    .filter((item) => !csvKeys.has(item.source_key) && !item.missing_from_crawl)
    .map((item) => item.source_key)

  return {
    inserts,
    updates,
    missingKeys,
    recheckKeys,
    unreadable: args.rows.filter((row) => row.unreadable).length,
    byDepartment,
    bySource,
  }
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname
  } catch {
    return ""
  }
}

function containsProductionRef(value: string): boolean {
  return value.includes(PRODUCTION_PROJECT_REF)
}

export type ResolvedTarget = {
  env: WikiMoveEnv
  url: string
  key: string
  ref: string
}

export function resolveTarget(
  env: string | undefined,
  processEnv: Record<string, string | undefined>
): ResolvedTarget {
  if (env !== "local" && env !== "staging" && env !== "prod") {
    throw new Error(
      "Refusing to run: --env local|staging|prod is required. Production also needs --confirm."
    )
  }

  if (env === "prod") {
    const url = processEnv.CANOPY_PROD_SUPABASE_URL ?? ""
    const key = processEnv.CANOPY_PROD_SUPABASE_SERVICE_ROLE_KEY ?? ""
    if (!url || !key) {
      throw new Error(
        "Production credentials not configured (CANOPY_PROD_SUPABASE_URL / CANOPY_PROD_SUPABASE_SERVICE_ROLE_KEY)."
      )
    }
    let host = ""
    try {
      host = new URL(url).hostname
    } catch {
      throw new Error("Production Supabase URL is invalid.")
    }
    if (host !== `${PRODUCTION_PROJECT_REF}.supabase.co`) {
      throw new Error(
        "Refusing to run: production URL host is not the canopy-hub-prod project."
      )
    }
    return { env, url, key, ref: PRODUCTION_PROJECT_REF }
  }

  if (env === "local") {
    const url = processEnv.NEXT_PUBLIC_SUPABASE_URL ?? ""
    const key = processEnv.SUPABASE_SERVICE_ROLE_KEY ?? ""
    if (!url || !key) {
      throw new Error(
        "Local credentials not configured (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)."
      )
    }
    if (containsProductionRef(url) || containsProductionRef(key)) {
      throw new Error("Refusing to run against production.")
    }
    let host = ""
    try {
      host = new URL(url).hostname
    } catch {
      throw new Error("Local Supabase URL is invalid.")
    }
    if (!["localhost", "127.0.0.1"].includes(host)) {
      throw new Error("Local seed requires a localhost Supabase URL.")
    }
    return { env, url, key, ref: "local" }
  }

  const url = processEnv.CANOPY_STAGING_SUPABASE_URL ?? ""
  const key = processEnv.CANOPY_STAGING_SUPABASE_SERVICE_ROLE_KEY ?? ""
  if (!url || !key) {
    throw new Error(
      "Staging credentials not configured (CANOPY_STAGING_SUPABASE_URL / CANOPY_STAGING_SUPABASE_SERVICE_ROLE_KEY)."
    )
  }
  if (
    containsProductionRef(url) ||
    containsProductionRef(key) ||
    containsProductionRef(env)
  ) {
    throw new Error("Refusing to run against production.")
  }
  let host = ""
  try {
    host = new URL(url).hostname
  } catch {
    throw new Error("Staging Supabase URL is invalid.")
  }
  if (host !== `${STAGING_PROJECT_REF}.supabase.co`) {
    throw new Error(
      `Refusing to run: staging URL host is ${host}, expected ${STAGING_PROJECT_REF}.supabase.co.`
    )
  }
  return { env, url, key, ref: STAGING_PROJECT_REF }
}

export function assertSafeTarget(target: ResolvedTarget) {
  if (target.env === "prod") {
    let host = ""
    try {
      host = new URL(target.url).hostname
    } catch {
      throw new Error("Production Supabase URL is invalid.")
    }
    if (
      target.ref !== PRODUCTION_PROJECT_REF ||
      host !== `${PRODUCTION_PROJECT_REF}.supabase.co`
    ) {
      throw new Error("Refusing to run: target is not the canopy-hub-prod project.")
    }
    return
  }
  const haystack = `${target.url} ${target.ref} ${target.env}`
  if (containsProductionRef(haystack)) {
    throw new Error("Refusing to run against production.")
  }
  if (target.env === "staging" && target.ref !== STAGING_PROJECT_REF) {
    throw new Error("Refusing to run: target is not the staging project.")
  }
  hostnameOf(target.url)
}

export type DeptCountsFile = {
  by_department: Record<string, { items: number }>
  by_source: Record<string, number>
}

export function formatPlan(plan: SeedPlan, mismatches: string[]): string {
  const lines = [
    `New: ${plan.inserts.length}`,
    `Updated: ${plan.updates.length}`,
    `Missing from crawl: ${plan.missingKeys.length}`,
    `Needs recheck: ${plan.recheckKeys.length}`,
    `Unreadable folders: ${plan.unreadable}`,
    "",
    "Per source (counted items + unreadable folders):",
  ]
  for (const source of [
    "training_wiki",
    "canva_marketing",
    "reverse_wiki",
  ] as const) {
    const stats = plan.bySource[source]
    lines.push(
      `  ${source}: ${stats.items} items + ${stats.unreadable} unreadable`
    )
  }
  lines.push("", "Per department (counted items + unreadable folders):")
  const names = Object.keys(plan.byDepartment).sort((a, b) =>
    a.localeCompare(b)
  )
  for (const name of names) {
    const stats = plan.byDepartment[name]
    lines.push(
      `  ${name}: ${stats.items} items + ${stats.unreadable} unreadable`
    )
  }
  if (mismatches.length) {
    lines.push("", "Count mismatches vs dept_counts_v2.json:")
    for (const mismatch of mismatches) lines.push(`  ${mismatch}`)
  } else {
    lines.push(
      "",
      "Counted items match dept_counts_v2.json by_department[*].items and by_source."
    )
  }
  return lines.join("\n")
}

export function compareCounts(
  plan: SeedPlan,
  expected: DeptCountsFile
): string[] {
  const mismatches: string[] = []
  const csvSourceName: Record<WikiMoveSource, string> = {
    training_wiki: "training wiki",
    canva_marketing: "Canva marketing",
    reverse_wiki: "Reverse wiki",
  }
  for (const [name, stats] of Object.entries(expected.by_department)) {
    const actual = plan.byDepartment[name]?.items ?? 0
    if (actual !== stats.items) {
      mismatches.push(
        `department ${name}: expected ${stats.items} items, got ${actual}`
      )
    }
  }
  for (const [name, count] of Object.entries(expected.by_source)) {
    const source = WIKI_MOVE_CSV_SOURCE[name]
    const actual = source ? plan.bySource[source].items : -1
    if (actual !== count) {
      mismatches.push(`source ${name}: expected ${count} items, got ${actual}`)
    }
  }
  for (const source of Object.keys(plan.bySource) as WikiMoveSource[]) {
    const label = csvSourceName[source]
    if (!(label in expected.by_source)) {
      mismatches.push(`source ${label}: unexpected in plan`)
    }
  }
  return mismatches
}
