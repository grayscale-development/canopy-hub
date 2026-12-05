import { readdirSync, readFileSync, realpathSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

import {
  wikiPdfExtractRoutes,
  wikiPdfSelfTestFixture,
} from "../lib/wiki-pdf-trace.mjs"

const fixtureName = path.posix.basename(wikiPdfSelfTestFixture)

function traceFiles(tracePath) {
  const trace = JSON.parse(readFileSync(tracePath, "utf8"))
  return Array.isArray(trace.files) ? trace.files.map(String) : null
}

function hasWorker(files) {
  return files.some(
    (file) =>
      file.includes("pdfjs-dist") &&
      file.endsWith("legacy/build/pdf.worker.mjs")
  )
}

function hasPdfLibrary(files) {
  return files.some(
    (file) =>
      file.includes("pdfjs-dist") && file.endsWith("legacy/build/pdf.mjs")
  )
}

function traceId(filePath) {
  return filePath
    .split(path.sep)
    .join("/")
    .replace(/^.*\.next\/server\//, ".next/server/")
}

export function nftPathForRoute(root, route) {
  const leaf = route.startsWith("/api/")
    ? "route.js.nft.json"
    : "page.js.nft.json"
  return path.join(root, ".next/server/app", route.slice(1), leaf)
}

function expectedTraceId(route) {
  const leaf = route.startsWith("/api/")
    ? "route.js.nft.json"
    : "page.js.nft.json"
  return `.next/server/app${route}/${leaf}`
}

export function assertWikiExtractTraces(root) {
  const serverDir = path.join(root, ".next/server")
  const failures = []
  let nftFiles = []
  try {
    nftFiles = readdirSync(serverDir, { recursive: true })
      .map(String)
      .filter((name) => name.endsWith(".nft.json"))
      .map((name) => path.join(serverDir, name))
  } catch {
    failures.push(
      `No build traces under ${serverDir}. Run pnpm build before this check.`
    )
  }

  const expectedTraces = new Set(wikiPdfExtractRoutes.map(expectedTraceId))
  const seen = new Map()
  for (const tracePath of nftFiles) {
    const files = traceFiles(tracePath)
    if (!files) {
      failures.push(`${tracePath} has no files array.`)
      continue
    }
    const id = traceId(tracePath)
    seen.set(id, files)
    if (!expectedTraces.has(id) && hasWorker(files)) {
      failures.push(
        `${path.relative(root, tracePath)} lists pdf.worker.mjs and does not extract PDFs.`
      )
    } else if (
      !expectedTraces.has(id) &&
      hasPdfLibrary(files) &&
      !hasWorker(files)
    ) {
      failures.push(
        `${path.relative(root, tracePath)} lists pdf.mjs and omits pdf.worker.mjs.`
      )
    }
  }

  for (const route of wikiPdfExtractRoutes) {
    const tracePath = nftPathForRoute(root, route)
    const files = seen.get(expectedTraceId(route))
    if (!files) {
      failures.push(
        `${route} has no trace at ${path.relative(root, tracePath)}.`
      )
      continue
    }
    if (!hasWorker(files)) {
      failures.push(`${route} trace does not list pdf.worker.mjs.`)
    }
    if (
      route === "/api/wiki/extract/selftest" &&
      !files.some((file) => file.includes(fixtureName))
    ) {
      failures.push(`${route} trace does not list ${fixtureName}.`)
    }
  }

  if (failures.length > 0) {
    throw new Error(failures.join("\n"))
  }
}

const invokedPath = process.argv[1]
let invokedDirectly = false
if (invokedPath) {
  try {
    invokedDirectly =
      realpathSync(invokedPath) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    invokedDirectly = false
  }
}
if (invokedDirectly) {
  try {
    assertWikiExtractTraces(fileURLToPath(new URL("..", import.meta.url)))
    console.log(
      `wiki extract traces ok (${wikiPdfExtractRoutes.length} routes list pdf.worker.mjs).`
    )
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}
