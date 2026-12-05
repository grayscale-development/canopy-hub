export type WikiAutosaveLeaveRequest = {
  href: string | null
  proceed: () => void
}

type WikiAutosaveGuardHandlers = {
  shouldWarn: () => boolean
  flush: () => Promise<"saved" | "clean" | "blocked">
  beacon?: () => void
}

let handlers: WikiAutosaveGuardHandlers | null = null
let confirmListener: ((request: WikiAutosaveLeaveRequest) => void) | null = null
let bypass = false
let leaveFlight: Promise<void> | null = null

export function registerWikiAutosaveHandlers(next: WikiAutosaveGuardHandlers) {
  handlers = next
  return () => {
    if (handlers === next) handlers = null
  }
}

export function onWikiAutosaveConfirm(
  listener: (request: WikiAutosaveLeaveRequest) => void
) {
  confirmListener = listener
  return () => {
    if (confirmListener === listener) confirmListener = null
  }
}

export function armWikiAutosaveBypass() {
  bypass = true
}

export function wikiAutosaveShouldWarn() {
  return Boolean(handlers?.shouldWarn())
}

/** Best-effort save when the browser is already leaving (Back, page hide). */
export function beaconWikiAutosave() {
  handlers?.beacon?.()
}

/** Clears the singleton so component tests do not leak a bypass or handler. */
export function resetWikiAutosaveGuardForTests() {
  handlers = null
  confirmListener = null
  bypass = false
  leaveFlight = null
}

export function requestWikiAutosaveLeave(request: WikiAutosaveLeaveRequest) {
  if (bypass) {
    bypass = false
    request.proceed()
    return Promise.resolve()
  }
  // Nothing to save: close or navigate in the same turn. Waiting on a
  // microtask leaves drawers open across the click that tried to close them.
  if (!handlers || !handlers.shouldWarn()) {
    request.proceed()
    return Promise.resolve()
  }
  const run = async () => {
    if (!handlers || !handlers.shouldWarn()) {
      request.proceed()
      return
    }
    const outcome = await handlers.flush()
    if (outcome !== "blocked" || !confirmListener) {
      request.proceed()
      return
    }
    confirmListener(request)
  }
  const flight = (leaveFlight ?? Promise.resolve()).then(run, run)
  leaveFlight = flight.finally(() => {
    if (leaveFlight === flight) leaveFlight = null
  })
  return flight
}

export function sameWikiPlace(currentHref: string, nextHref: string) {
  const current = new URL(currentHref, "http://localhost")
  const next = new URL(nextHref, current.origin)
  return current.pathname === next.pathname && current.search === next.search
}
