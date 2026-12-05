import "server-only"

const PRODUCTION_REF = "rvwmxbuycfbmntxkovmn"
const STAGING_REF = "lnzxjlsojwwnkqxzhizj"

/**
 * Same shape as the alerts scan gate. The 15-minute cron is in vercel.json
 * but does no work until Zach turns the matching flag on. Feature work must
 * not set that flag.
 */
export function wikiReindexJobGate():
  | { allowed: true }
  | { allowed: false; reason: string } {
  const runtimeEnv = process.env
  let urls: URL[]
  try {
    urls = [
      new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""),
      new URL(runtimeEnv.NEXT_PUBLIC_SUPABASE_URL ?? ""),
    ]
  } catch {
    return { allowed: false, reason: "Supabase URL is missing or invalid" }
  }

  const matchesProject = (ref: string) =>
    urls.every(
      (url) =>
        url.protocol === "https:" &&
        url.hostname === `${ref}.supabase.co` &&
        url.port === "" &&
        url.username === "" &&
        url.password === ""
    )

  if (matchesProject(PRODUCTION_REF)) {
    return process.env.CANOPY_ALLOW_PRODUCTION_WIKI_REINDEX === "true"
      ? { allowed: true }
      : { allowed: false, reason: "Production wiki reindex job is not enabled" }
  }
  if (matchesProject(STAGING_REF)) {
    return process.env.CANOPY_ALLOW_STAGING_WIKI_REINDEX === "true"
      ? { allowed: true }
      : { allowed: false, reason: "Staging wiki reindex job is not enabled" }
  }
  return { allowed: false, reason: "Supabase URL is not a wiki reindex project" }
}
