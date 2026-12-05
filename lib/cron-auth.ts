import { timingSafeEqual } from "node:crypto"

function bearerToken(request: Request) {
  return request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1] ?? ""
}

function timingSafeStringEqual(actual: string, expected: string) {
  const left = Buffer.from(actual)
  const right = Buffer.from(expected)
  if (left.length === 0 || left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/**
 * Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`.
 * `/api/wiki/alerts/scan` compares that bearer to `CANOPY_ALERTS_SCAN_SECRET`.
 * Production sets the two variables to the same value. Accept either.
 */
export function cronRequestAuthorized(request: Request) {
  const bearer = bearerToken(request)
  if (!bearer) return false
  const secrets = [process.env.CRON_SECRET, process.env.CANOPY_ALERTS_SCAN_SECRET].filter(
    (value): value is string => Boolean(value)
  )
  return secrets.some((secret) => timingSafeStringEqual(bearer, secret))
}

export function redactCronSecrets(message: string) {
  let redacted = message
  for (const secret of [process.env.CRON_SECRET, process.env.CANOPY_ALERTS_SCAN_SECRET]) {
    if (secret) redacted = redacted.replaceAll(secret, "[redacted]")
  }
  return redacted
}
