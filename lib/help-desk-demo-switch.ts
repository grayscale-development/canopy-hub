export const HELP_DESK_DEMO_ACCOUNTS = {
  "andrew.bird@canopy.test": {
    name: "Andrew Bird (HR lead)",
    other: "theo.nash@canopy.test",
  },
  "theo.nash@canopy.test": {
    name: "Theo Nash (IT)",
    other: "andrew.bird@canopy.test",
  },
} as const

export function demoSwitchTarget(
  email: string | undefined,
  enabled: boolean,
  production: boolean,
  url: string
) {
  if (
    !enabled ||
    production ||
    !/^http:\/\/(localhost|127\.0\.0\.1):54321$/.test(url)
  )
    return null
  const key = email?.toLowerCase() as
    | keyof typeof HELP_DESK_DEMO_ACCOUNTS
    | undefined
  return key && Object.hasOwn(HELP_DESK_DEMO_ACCOUNTS, key)
    ? HELP_DESK_DEMO_ACCOUNTS[key]
    : null
}
