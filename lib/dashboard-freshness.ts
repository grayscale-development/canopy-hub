const PHOENIX = "America/Phoenix"

export const SNAPSHOT_SLOW_MS = 3000

// A snapshot timestamp this far ahead of the server clock is not usable.
// A few minutes of clock skew still counts as fresh.
export const FUTURE_COMPUTED_AT_MS = 36 * 60 * 60 * 1000

export type SnapshotFreshness = "fresh" | "delayed"

function phoenixParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: PHOENIX,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
  }).formatToParts(date)
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? ""
  return {
    iso: `${read("year")}-${read("month")}-${read("day")}`,
    weekday: read("weekday"),
  }
}

function addIsoDays(iso: string, days: number) {
  const [year, month, day] = iso.split("-").map(Number)
  const utc = new Date(Date.UTC(year, month - 1, day + days))
  return utc.toISOString().slice(0, 10)
}

function weekdayOfPhoenixDate(iso: string) {
  // Noon in Phoenix (UTC-7, no DST) so the calendar date cannot roll.
  return phoenixParts(new Date(`${iso}T19:00:00.000Z`)).weekday
}

/**
 * Next Monday–Friday date after `iso`. Weekends are skipped. A weekday that
 * is a company holiday is still a business day: there is no holiday calendar.
 * Friday's next business day is Monday.
 */
export function nextBusinessDay(iso: string) {
  let cursor = addIsoDays(iso, 1)
  for (let step = 0; step < 7; step += 1) {
    const weekday = weekdayOfPhoenixDate(cursor)
    if (weekday !== "Sat" && weekday !== "Sun") return cursor
    cursor = addIsoDays(cursor, 1)
  }
  return cursor
}

export function phoenixCalendarDate(date: Date) {
  return phoenixParts(date).iso
}

/**
 * A snapshot taken on Phoenix date D is fresh through the end of the next
 * business day after D, inclusive. Friday is fresh through Monday.
 */
export function snapshotFreshness(computedAt: Date, now: Date): SnapshotFreshness {
  if (Number.isNaN(computedAt.getTime()) || Number.isNaN(now.getTime())) {
    return "delayed"
  }
  if (computedAt.getTime() - now.getTime() > FUTURE_COMPUTED_AT_MS) {
    return "delayed"
  }
  const validThrough = nextBusinessDay(phoenixCalendarDate(computedAt))
  return phoenixCalendarDate(now) <= validThrough ? "fresh" : "delayed"
}

export function isSlowDuration(durationMs: number) {
  return durationMs > SNAPSHOT_SLOW_MS
}

export function formatUpdatedAt(computedAt: Date) {
  const formatted = new Intl.DateTimeFormat("en-US", {
    timeZone: PHOENIX,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(computedAt)
  return `Updated ${formatted} America/Phoenix`
}

export function delayedReportNotice(computedAt: Date) {
  return `This report is delayed. ${formatUpdatedAt(computedAt)}.`
}
