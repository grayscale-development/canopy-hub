import {
  isLocalHelpDeskUrl,
  resetHelpDeskFixtures,
} from "../tests/setup/help-desk-fixtures"

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? ""
  if (!url || !key)
    throw new Error("Supabase URL and service role key are required")
  const allowStaging = process.env.HELP_DESK_DEMO_ALLOW_REMOTE === "staging"
  if (!isLocalHelpDeskUrl(url) && !allowStaging) {
    throw new Error("Refusing to reset a non-local Supabase database")
  }
  await resetHelpDeskFixtures(url, key, allowStaging)
  console.log("Help Desk demo fixtures reset.")
}

main().catch((error) => {
  console.error(
    error instanceof Error ? error.message : "Help Desk reset failed"
  )
  process.exitCode = 1
})
