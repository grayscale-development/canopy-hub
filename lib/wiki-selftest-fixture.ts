import { existsSync } from "node:fs"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"

import { WIKI_SELFTEST_FIXTURE_BASE64 } from "@/lib/wiki-selftest-fixture-bytes"

export const WIKI_SELFTEST_FIXTURE_RELATIVE =
  "tests/fixtures/wiki-samples/it-password-reset-doc.pdf"

function walkRoots(start: string, limit: number) {
  const roots: string[] = []
  let dir = start
  for (let i = 0; i < limit; i += 1) {
    roots.push(dir)
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return roots
}

export function wikiSelftestFixtureCandidates(
  cwd = process.cwd(),
  moduleDir = path.dirname(fileURLToPath(import.meta.url))
) {
  const seen = new Set<string>()
  const candidates: string[] = []
  for (const root of [...walkRoots(cwd, 6), ...walkRoots(moduleDir, 8)]) {
    const candidate = path.join(root, WIKI_SELFTEST_FIXTURE_RELATIVE)
    if (seen.has(candidate)) continue
    seen.add(candidate)
    candidates.push(candidate)
  }
  return candidates
}

export function wikiSelftestFixtureBytes() {
  return Buffer.from(WIKI_SELFTEST_FIXTURE_BASE64, "base64")
}

export async function readWikiSelftestFixture(
  options: {
    candidates?: string[]
    exists?: (candidate: string) => boolean
    read?: (candidate: string) => Promise<Buffer>
  } = {}
) {
  const candidates = options.candidates ?? wikiSelftestFixtureCandidates()
  const exists = options.exists ?? existsSync
  const read = options.read ?? ((candidate: string) => readFile(candidate))
  for (const candidate of candidates) {
    if (!exists(candidate)) continue
    return read(candidate)
  }
  return wikiSelftestFixtureBytes()
}
