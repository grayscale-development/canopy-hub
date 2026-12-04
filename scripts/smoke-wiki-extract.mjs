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
    env: {
      ...process.env,
      CRON_SECRET: secret,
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

const stop = () => {
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGTERM")
  }
}

const deadline = Date.now() + 90_000
let body = null
let status = 0
try {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      console.error(logs)
      throw new Error(`next start exited ${child.exitCode} before the self-test.`)
    }
    try {
      const response = await fetch(
        `http://127.0.0.1:${port}/api/wiki/extract/selftest`,
        { headers: { authorization: `Bearer ${secret}` } }
      )
      status = response.status
      body = await response.json()
      break
    } catch {
      await delay(250)
    }
  }
} finally {
  stop()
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
if (!ok) {
  process.exit(1)
}
