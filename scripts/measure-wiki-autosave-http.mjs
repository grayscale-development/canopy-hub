#!/usr/bin/env node
/**
 * End-to-end autosave timing against `next start` and a local Supabase stub.
 *
 * Build first so the public URL is inlined at the stub (do not print .env.local):
 *   NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:55448 \
 *   NEXT_PUBLIC_SUPABASE_ANON_KEY=stub-anon-key \
 *   corepack pnpm exec next build
 *   corepack pnpm exec next start --port 3007
 *
 * Stub port 55448. App port 3007. Not the shared stack on 54321–54327.
 * The stub answers immediately, so this is app-server time, not hosted
 * Supabase or a wide-area network.
 *
 *   node scripts/measure-wiki-autosave-http.mjs
 */
import http from "node:http"

const STUB_PORT = 55448
const APP = process.env.AUTOSAVE_MEASURE_URL ?? "http://127.0.0.1:3007"
const RUNS = 30
const USER_ID = "11111111-1111-4111-8111-111111111111"
const PERMISSION_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
const NODE_ID = "10000000-0000-4000-8000-000000000001"
const SESSION_ID = "44444444-4444-4444-8444-444444444444"

function sessionCookie() {
  const session = {
    access_token: "stub-access-token",
    refresh_token: "stub-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: USER_ID, aud: "authenticated", role: "authenticated" },
  }
  const encoded =
    "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url")
  return `sb-127-auth-token=${encoded}`
}

function startStub() {
  const server = http.createServer((req, res) => {
    const url = req.url ?? "/"
    if (url.startsWith("/auth/v1/user")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ id: USER_ID, aud: "authenticated", role: "authenticated" }))
      return
    }
    if (url.includes("/user_permissions")) {
      // head:true reads Content-Range. A body on HEAD hides that header from fetch.
      res.writeHead(200, {
        "content-type": "application/json",
        "content-range": "*/1",
      })
      if (req.method === "HEAD") res.end()
      else res.end("[]")
      return
    }
    if (url.includes("/permissions")) {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ id: PERMISSION_ID }))
      return
    }
    if (url.includes("/rpc/autosave_wiki_page") && req.method === "POST") {
      res.writeHead(200, { "content-type": "application/json" })
      res.end(
        JSON.stringify({
          ok: true,
          content_version: 2,
          revision_id: "20000000-0000-4000-8000-000000000002",
          coalesced: true,
        })
      )
      return
    }
    res.writeHead(404, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "stub miss", path: url.split("?")[0] }))
  })
  return new Promise((resolve) => {
    server.listen(STUB_PORT, "127.0.0.1", () => resolve(server))
  })
}

function percentile(sorted, p) {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]
}

function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b)
  const sum = sorted.reduce((total, value) => total + value, 0)
  return {
    n: sorted.length,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    min: sorted[0],
    avg: sum / sorted.length,
    max: sorted[sorted.length - 1],
  }
}

async function once(body) {
  const started = performance.now()
  const response = await fetch(`${APP}/api/wiki/autosave`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: APP,
      cookie: sessionCookie(),
    },
    body: JSON.stringify(body),
  })
  const text = await response.text()
  const elapsed = performance.now() - started
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${text.slice(0, 180)}`)
  }
  return elapsed
}

function payload(chars) {
  return {
    nodeId: NODE_ID,
    expectedVersion: 1,
    editorSessionId: SESSION_ID,
    editSeq: 1,
    blocks: [
      {
        type: "paragraph",
        content: chars ? "a".repeat(chars) : "Hello",
      },
    ],
  }
}

async function measure(label, body) {
  for (let i = 0; i < 3; i += 1) await once(body)
  const samples = []
  for (let i = 0; i < RUNS; i += 1) samples.push(await once(body))
  const stats = summarize(samples)
  const line = `| ${label} | ${stats.n} | ${stats.p50.toFixed(1)} | ${stats.p95.toFixed(1)} | ${stats.min.toFixed(1)} | ${stats.avg.toFixed(1)} | ${stats.max.toFixed(1)} |`
  console.log(line)
  return stats
}

const stub = await startStub()
try {
  console.log(`App ${APP}, stub 127.0.0.1:${STUB_PORT}, n=${RUNS}`)
  await measure("HTTP autosave, typical paragraph", payload(0))
  await measure("HTTP autosave, ~200 KB paragraph", payload(200_000))
} finally {
  await new Promise((resolve) => stub.close(resolve))
}
