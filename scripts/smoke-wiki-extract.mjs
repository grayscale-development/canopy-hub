import { spawn } from "node:child_process"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const port = 35442
const secret = "smoke-cron-secret"
const tracePath = path.join(
  root,
  ".next/server/app/api/wiki/extract/selftest/route.js.nft.json"
)

const trace = JSON.parse(await readFile(tracePath, "utf8"))
const traced = Array.isArray(trace.files) ? trace.files : []
if (!traced.some((file) => String(file).includes("it-password-reset-doc.pdf"))) {
  console.error("Self-test fixture is missing from the server trace.")
  process.exit(1)
}

const child = spawn(
  process.execPath,
  [path.join(root, "node_modules/next/dist/bin/next"), "start", "-p", String(port)],
  {
    cwd: root,
    detached: true,
    env: {
      ...process.env,
      CRON_SECRET: secret,
      // Prove the locked production path. Preview is covered by vitest.
      VERCEL_ENV: "production",
      NODE_OPTIONS: [process.env.NODE_OPTIONS, "--require ./scripts/block-canvas.cjs"]
        .filter(Boolean)
        .join(" "),
    },
    stdio: ["ignore", "pipe", "pipe"],
  }
)

let logs = ""
const remember = (chunk) => {
  logs = `${logs}${chunk}`.slice(-4000)
}
child.stdout.on("data", remember)
child.stderr.on("data", remember)
child.on("error", (error) => {
  logs = `${logs}\n${error.message}`.slice(-4000)
})

let stopping = null
const stop = () => {
  if (stopping) return stopping
  stopping = (async () => {
    if (child.exitCode !== null || !child.pid) return
    try {
      process.kill(-child.pid, "SIGTERM")
    } catch {
      child.kill("SIGTERM")
    }
    const exited = await Promise.race([
      new Promise((resolve) => child.once("exit", () => resolve(true))),
      delay(5_000).then(() => false),
    ])
    if (!exited && child.exitCode === null && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL")
      } catch {
        child.kill("SIGKILL")
      }
    }
  })()
  return stopping
}

process.on("SIGTERM", () => {
  stop().finally(() => process.exit(1))
})
process.on("SIGINT", () => {
  stop().finally(() => process.exit(1))
})

const deadline = Date.now() + 90_000
let body = null
let status = 0
let exitCode = 1
try {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      console.error(logs)
      throw new Error(`next start exited ${child.exitCode} before the self-test.`)
    }
    try {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/wiki/extract/selftest`,
        {
          headers: { authorization: `Bearer ${secret}` },
          signal: AbortSignal.timeout(15_000),
        }
      )
      status = response.status
      body = await response.json()
      break
    } catch {
      await delay(250)
    }
  }

  if (!body) {
    console.error(logs)
    throw new Error("Self-test did not answer.")
  }

  const preview = typeof body.preview === "string" ? body.preview : ""
  const ok =
    status === 200 &&
    body.ok === true &&
    body.chars >= 400 &&
    body.pages >= 1 &&
    body.ms < 5000 &&
    body.extractor === "pdf-parse" &&
    preview.includes("Password Reset") &&
    preview.length <= 80

  console.log(JSON.stringify({ status, body }))
  exitCode = ok ? 0 : 1
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  exitCode = 1
} finally {
  await stop()
}

process.exit(exitCode)
