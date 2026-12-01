"use client"

import * as React from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  ArrowRightLeft,
  Check,
  ClipboardList,
  ExternalLink,
  File,
  FileArchive,
  FileSpreadsheet,
  FileText,
  Folder,
  Image as ImageIcon,
  Palette,
  Presentation,
  Video,
  X,
} from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  WikiMoveDialogs,
  type WikiMoveDialogRequest,
} from "@/components/wiki/wiki-move-dialogs"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import {
  buildWikiBreadcrumbs,
  isUnarchivedWikiBranch,
  type WikiNodeRow,
} from "@/lib/wiki"
import { buildNumericWikiPath } from "@/lib/wiki-paths"
import type { WikiMoveReason } from "@/lib/wiki-move"
import {
  formatWikiMoveDate,
  formatWikiMoveProgress,
  groupWikiMoveItems,
  parseWikiMoveFilters,
  readWikiMoveFilterPicks,
  resolveWikiMoveFilters,
  serializeWikiMoveFilterPicks,
  wikiMoveActionError,
  wikiMoveDepartmentFilterOptions,
  wikiMoveDepartmentLabel,
  wikiMoveExternalHref,
  wikiMoveFilterStorageKey,
  wikiMoveItemVisible,
  wikiMoveMetaLine,
  wikiMoveProgressFor,
  wikiMoveReasonLabel,
  wikiMoveSearchHref,
  wikiMoveSourceTag,
  wikiMoveTypeLabel,
  type WikiMoveDepartmentOption,
  type WikiMoveFilters,
  type WikiMoveItemView,
  type WikiMoveReassignment,
} from "@/lib/wiki-move-view"

const STATUS_OPTIONS = [
  { value: "all", label: "All" },
  { value: "todo", label: "To do" },
  { value: "done", label: "Done" },
  { value: "recent", label: "Recently transferred in" },
] as const

function errorText(error: unknown) {
  if (
    error &&
    typeof error === "object" &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message
  }
  return error instanceof Error ? error.message : ""
}

function versionFrom(data: unknown) {
  const version = typeof data === "number" ? data : Number(data)
  return Number.isInteger(version) && version > 0 ? version : null
}

function TypeIcon({ itemType }: { itemType: string }) {
  const label = wikiMoveTypeLabel(itemType).toLocaleLowerCase()
  const Icon = label.includes("folder")
    ? Folder
    : label.includes("pdf") || label.includes("doc") || label.includes("word")
      ? FileText
      : label.includes("sheet") || label.includes("excel")
        ? FileSpreadsheet
        : label.includes("slide") || label.includes("powerpoint")
          ? Presentation
          : label.includes("image")
            ? ImageIcon
            : label.includes("video")
              ? Video
              : label.includes("form")
                ? ClipboardList
                : label.includes("archive") || label.includes("compressed")
                  ? FileArchive
                  : label.includes("canva")
                    ? Palette
                    : File
  return (
    <Icon
      className="size-4 shrink-0 text-muted-foreground"
      aria-hidden
    />
  )
}

function markOpener(event: React.MouseEvent<HTMLButtonElement>) {
  document
    .querySelectorAll<HTMLElement>("[data-wiki-move-opener]")
    .forEach((element) => element.removeAttribute("data-wiki-move-opener"))
  event.currentTarget.setAttribute("data-wiki-move-opener", "true")
}


function readStoredPicks(userId: string) {
  const key = wikiMoveFilterStorageKey(userId)
  if (!key) return null
  try {
    return readWikiMoveFilterPicks(window.localStorage.getItem(key))
  } catch {
    return null
  }
}

function writeStoredPicks(userId: string, next: WikiMoveFilters) {
  const key = wikiMoveFilterStorageKey(userId)
  if (!key) return
  try {
    window.localStorage.setItem(
      key,
      serializeWikiMoveFilterPicks({ dept: next.dept, status: next.status })
    )
  } catch {
    // Private mode or a full quota should not break the page.
  }
}

export function WikiMoveTracker({
  initialFilters,
  initialItems,
  initialEvents,
  departments,
  names,
  nodes,
  archivedNodes,
  signature,
  currentUserId,
  departmentIds,
  occupiedDepartmentIds,
}: {
  initialFilters: WikiMoveFilters
  initialItems: WikiMoveItemView[]
  initialEvents: WikiMoveReassignment[]
  departments: WikiMoveDepartmentOption[]
  names: Record<string, string>
  nodes: WikiNodeRow[]
  archivedNodes: WikiNodeRow[]
  signature: string
  currentUserId: string
  departmentIds: string[]
  defaultDepartmentId: string
  occupiedDepartmentIds?: readonly (string | null)[]
}) {
  const router = useRouter()
  const [data, setData] = React.useState({
    signature,
    items: initialItems,
    events: initialEvents,
    dept: initialFilters.dept,
  })
  if (data.signature !== signature) {
    setData({
      signature,
      items: initialItems,
      events: initialEvents,
      dept: initialFilters.dept,
    })
  }
  const items = data.items
  const events = data.events
  const [filters, setFilters] = React.useState(initialFilters)
  const [pendingIds, setPendingIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [conflict, setConflict] = React.useState<string | null>(null)
  const [dialog, setDialog] = React.useState<WikiMoveDialogRequest | null>(null)
  const pendingRef = React.useRef(false)
  const writeQueue = React.useRef<Promise<unknown>[]>([])
  const commitQueue = React.useRef<Promise<unknown>[]>([])
  const holds = React.useRef(new Map<string, number>())
  const generation = React.useRef(new Map<string, number>())
  const searchDirty = React.useRef(false)
  const filtersRef = React.useRef(filters)
  const navToken = React.useRef(0)
  const departmentIdsKey = departmentIds.join("\n")

  React.useLayoutEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const hasDept = Boolean(params.get("dept")?.trim())
    const hasStatus = Boolean(params.get("status")?.trim())
    const saved = readStoredPicks(currentUserId)
    const current = filtersRef.current
    const next =
      hasDept || hasStatus || saved
        ? resolveWikiMoveFilters(params, {
            departmentIds,
            occupiedDepartmentIds,
            saved,
            q: current.q,
          })
        : current
    filtersRef.current = next
    if (
      next.dept !== current.dept ||
      next.status !== current.status ||
      next.q !== current.q
    ) {
      setFilters(next)
    }
    writeStoredPicks(currentUserId, next)
    const href = wikiMoveSearchHref(next)
    const location = `${window.location.pathname}${window.location.search}`
    if (location !== href) window.history.replaceState(null, "", href)
    if (next.dept !== initialFilters.dept) {
      router.replace(href)
    }
    // URL params win, then saved picks, then the current (server) filters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  React.useEffect(() => {
    function onPop() {
      const params = new URLSearchParams(window.location.search)
      const next = parseFromWindow(params, departmentIds)
      filtersRef.current = next
      setFilters(next)
      writeStoredPicks(currentUserId, next)
      searchDirty.current = false
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [departmentIdsKey, departmentIds, currentUserId])

  React.useEffect(() => {
    let ready = false
    const arm = window.setTimeout(() => {
      ready = true
    }, 0)
    function refresh() {
      if (
        !ready ||
        document.visibilityState === "hidden" ||
        pendingRef.current
      ) {
        return
      }
      router.refresh()
    }
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.clearTimeout(arm)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [router])

  const movedInByItem = React.useMemo(() => {
    const map = new Map<string, WikiMoveReassignment>()
    for (const event of events) {
      const key = `${event.itemId}:${event.toDepartmentId ?? ""}`
      const current = map.get(key)
      if (
        !current ||
        event.createdAt > current.createdAt ||
        (event.createdAt === current.createdAt &&
          event.eventId > current.eventId)
      ) {
        map.set(key, event)
      }
    }
    return map
  }, [events])

  const visible = React.useMemo(
    () =>
      items.filter((item) =>
        wikiMoveItemVisible(
          item,
          filters,
          movedInByItem.get(`${item.id}:${item.departmentId ?? ""}`) ?? null
        )
      ),
    [items, filters, movedInByItem]
  )
  const groups = React.useMemo(() => groupWikiMoveItems(visible), [visible])
  // Keep the count on the loaded department while the next one is in flight.
  const progress = React.useMemo(
    () =>
      wikiMoveProgressFor(items, {
        dept: data.dept,
      }),
    [items, data.dept]
  )
  const progressText = formatWikiMoveProgress(progress)
  const departmentLabel = wikiMoveDepartmentLabel(filters.dept, departments)
  const departmentReady = data.dept === filters.dept

  function commitFilters(
    next: WikiMoveFilters,
    mode: "push" | "replace" = "push"
  ) {
    const deptChanged = next.dept !== filtersRef.current.dept
    filtersRef.current = next
    setFilters(next)
    writeStoredPicks(currentUserId, next)
    if (deptChanged) {
      // The server loads that department. Wait for an in-flight decision so
      // the next read sees it, and read the latest filters so a status change
      // during that wait is included. Source, status, and search stay here.
      const token = ++navToken.current
      void waitForWrites().then(() => {
        if (navToken.current !== token) return
        const href = wikiMoveSearchHref(filtersRef.current)
        if (mode === "replace") router.replace(href)
        else router.push(href)
      })
      return
    }
    const href = wikiMoveSearchHref(next)
    if (mode === "replace") window.history.replaceState(null, "", href)
    else window.history.pushState(null, "", href)
  }

  function showFailure(error: unknown) {
    const message = wikiMoveActionError(errorText(error))
    setConflict(message)
    if (message.startsWith("This changed since")) {
      setDialog(null)
      router.refresh()
    }
  }

  async function latestEventId(itemId: string) {
    const supabase = createSupabaseBrowserClient()
    const event = await supabase
      .from("wiki_move_events")
      .select("id")
      .eq("item_id", itemId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle()
    if (event.error || !event.data?.id) return null
    return String(event.data.id)
  }

  function replaceItem(
    next: WikiMoveItemView,
    extraEvent?: WikiMoveReassignment
  ) {
    setData((current) => ({
      ...current,
      items: current.items.map((item) => (item.id === next.id ? next : item)),
      events: extraEvent ? [extraEvent, ...current.events] : current.events,
    }))
  }

  function syncPending(itemId: string, active: boolean) {
    setPendingIds((current) => {
      const next = new Set(current)
      if (active) next.add(itemId)
      else next.delete(itemId)
      return next
    })
  }

  function hold(itemId: string, promise: Promise<unknown>) {
    holds.current.set(itemId, (holds.current.get(itemId) ?? 0) + 1)
    syncPending(itemId, true)
    writeQueue.current.push(promise)
    pendingRef.current = true
    void promise.finally(() => {
      writeQueue.current = writeQueue.current.filter((item) => item !== promise)
      const left = (holds.current.get(itemId) ?? 1) - 1
      if (left <= 0) {
        holds.current.delete(itemId)
        syncPending(itemId, false)
      } else {
        holds.current.set(itemId, left)
      }
      pendingRef.current = writeQueue.current.length > 0
    })
  }

  function trackCommit(promise: Promise<unknown>) {
    commitQueue.current.push(promise)
    void promise.finally(() => {
      commitQueue.current = commitQueue.current.filter(
        (item) => item !== promise
      )
    })
  }

  function waitForWrites() {
    return Promise.all(
      commitQueue.current.map((item) => item.catch(() => undefined))
    )
  }

  function bump(itemId: string) {
    const next = (generation.current.get(itemId) ?? 0) + 1
    generation.current.set(itemId, next)
    return next
  }

  // The row reverts, and the same toast becomes "Undone", before the undo RPC.
  // Sonner keeps the previous action unless this update clears it. A new toast
  // after dismiss waits out the exit animation, so Undo stays on this id.
  // The event id arrives afterwards. The original save does not refetch.
  function startWrite(
    snapshot: WikiMoveItemView,
    next: WikiMoveItemView,
    message: string,
    run: () => Promise<{ version: number | null; error: unknown }>,
    extraEvent?: WikiMoveReassignment
  ) {
    if ((holds.current.get(snapshot.id) ?? 0) > 0) return
    const gen = bump(snapshot.id)
    const optimisticEventId = extraEvent?.eventId
    replaceItem(next, extraEvent)
    setDialog(null)
    setConflict(null)
    let finish: (result: {
      ok: boolean
      version: number
      eventId: string | null
    }) => void = () => undefined
    const ready = new Promise<{
      ok: boolean
      version: number
      eventId: string | null
    }>((resolve) => {
      finish = resolve
    })
    let toastId: string | number = ""
    // The original save's version, once we know the undo RPC is worth calling.
    let decided: { version: number; eventId: string } | null = null
    function reportUndoFailure(error: unknown) {
      toast.error(wikiMoveActionError(errorText(error)), {
        id: toastId,
        action: undefined,
      })
      showFailure(error)
    }
    function restoreDecidedRow(version: number, eventId: string) {
      setData((current) => {
        let events = current.events
        if (extraEvent) {
          const present = current.events.some(
            (event) =>
              event.eventId === eventId || event.eventId === optimisticEventId
          )
          if (!present) events = [{ ...extraEvent, eventId }, ...current.events]
        }
        return {
          ...current,
          items: current.items.map((item) =>
            item.id === snapshot.id ? { ...next, version } : item
          ),
          events,
        }
      })
    }
    toastId = toast.success(message, {
      duration: 12000,
      action: {
        label: "Undo",
        onClick: () => {
          const undoGen = bump(snapshot.id)
          setData((current) => ({
            ...current,
            items: current.items.map((item) =>
              item.id === snapshot.id ? snapshot : item
            ),
            events: optimisticEventId
              ? current.events.filter(
                  (event) => event.eventId !== optimisticEventId
                )
              : current.events,
          }))
          toast.success("Undone", {
            id: toastId,
            duration: 4000,
            action: undefined,
          })
          const undoTask = ready
            .then(async (result) => {
              if (generation.current.get(snapshot.id) !== undoGen) return
              if (!result.ok || !result.eventId) {
                reportUndoFailure(new Error("Could not save that change."))
                router.refresh()
                return
              }
              decided = { version: result.version, eventId: result.eventId }
              const supabase = createSupabaseBrowserClient()
              const { data: nextVersion, error } = await supabase.rpc(
                "wiki_move_undo",
                {
                  p_item_id: snapshot.id,
                  p_event_id: result.eventId,
                  p_expected_version: result.version,
                }
              )
              const restored = versionFrom(nextVersion)
              if (generation.current.get(snapshot.id) !== undoGen) return
              if (error || restored === null) {
                throw error ?? new Error("Could not save that change.")
              }
              setData((current) => ({
                ...current,
                items: current.items.map((item) =>
                  item.id === snapshot.id
                    ? { ...snapshot, version: restored }
                    : item
                ),
              }))
              // Department changes remount the list from the server. Refresh so
              // an undo started on the previous department drops the row there.
              router.refresh()
            })
            .catch((error: unknown) => {
              if (generation.current.get(snapshot.id) !== undoGen) return
              if (decided) restoreDecidedRow(decided.version, decided.eventId)
              reportUndoFailure(error)
            })
          hold(snapshot.id, undoTask)
          trackCommit(undoTask)
        },
      },
    })
    let releaseCommit: () => void = () => undefined
    const committed = new Promise<void>((resolve) => {
      releaseCommit = resolve
    })
    trackCommit(committed)
    const saved = (async () => {
      try {
        const { version, error } = await run()
        releaseCommit()
        if (error || version === null) {
          throw error ?? new Error("Could not save that change.")
        }
        const eventId = await latestEventId(snapshot.id)
        if (
          extraEvent &&
          eventId &&
          generation.current.get(snapshot.id) === gen
        ) {
          setData((current) => ({
            ...current,
            events: current.events.map((event) =>
              event.eventId === optimisticEventId
                ? { ...event, eventId }
                : event
            ),
          }))
        }
        if (
          generation.current.get(snapshot.id) === gen &&
          version !== next.version
        ) {
          setData((current) => ({
            ...current,
            items: current.items.map((item) =>
              item.id === snapshot.id ? { ...item, version } : item
            ),
          }))
        }
        finish({ ok: Boolean(eventId), version, eventId })
      } catch (error) {
        releaseCommit()
        finish({ ok: false, version: snapshot.version, eventId: null })
        if (generation.current.get(snapshot.id) !== gen) return
        toast.dismiss(toastId)
        replaceItem(snapshot)
        if (optimisticEventId) {
          setData((current) => ({
            ...current,
            events: current.events.filter(
              (event) => event.eventId !== optimisticEventId
            ),
          }))
        }
        showFailure(error)
      }
    })()
    hold(snapshot.id, saved)
  }

  function onMoved(item: WikiMoveItemView, hubNodeId: string | null) {
    startWrite(
      item,
      {
        ...item,
        status: "moved",
        hubNodeId,
        reason: null,
        decisionNote: null,
        decidedBy: currentUserId,
        decidedAt: new Date().toISOString(),
        needsRecheck: false,
        version: item.version + 1,
      },
      "Transferred to Hub",
      async () => {
        const supabase = createSupabaseBrowserClient()
        const { data: version, error } = await supabase.rpc(
          "wiki_move_decide",
          {
            p_item_id: item.id,
            p_expected_version: item.version,
            p_action: "moved",
            p_reason: null,
            p_note: null,
            p_hub_node_id: hubNodeId,
          }
        )
        return { version: versionFrom(version), error }
      }
    )
  }

  function onNotNeeded(
    item: WikiMoveItemView,
    reason: WikiMoveReason,
    note: string | null
  ) {
    startWrite(
      item,
      {
        ...item,
        status: "not_needed",
        hubNodeId: null,
        reason,
        decisionNote: note,
        decidedBy: currentUserId,
        decidedAt: new Date().toISOString(),
        needsRecheck: false,
        version: item.version + 1,
      },
      "Marked not needed",
      async () => {
        const supabase = createSupabaseBrowserClient()
        const { data: version, error } = await supabase.rpc(
          "wiki_move_decide",
          {
            p_item_id: item.id,
            p_expected_version: item.version,
            p_action: "not_needed",
            p_reason: reason,
            p_note: note,
            p_hub_node_id: null,
          }
        )
        return { version: versionFrom(version), error }
      }
    )
  }

  function onReassign(
    item: WikiMoveItemView,
    departmentId: string | null,
    note: string | null
  ) {
    const target =
      departmentId === null
        ? "Unassigned"
        : (departments.find((entry) => entry.id === departmentId)?.title ??
          "that team")
    const fromTitle =
      item.departmentId === null
        ? item.departmentTitle || "Unassigned"
        : (departments.find((entry) => entry.id === item.departmentId)?.title ??
          item.departmentTitle ??
          "Unassigned")
    startWrite(
      item,
      {
        ...item,
        departmentId,
        departmentTitle: departmentId === null ? null : target,
        version: item.version + 1,
      },
      `Sent to ${target}`,
      async () => {
        const supabase = createSupabaseBrowserClient()
        const { data: version, error } = await supabase.rpc(
          "wiki_move_reassign",
          {
            p_item_id: item.id,
            p_expected_version: item.version,
            p_to_department_id: departmentId,
            p_note: note,
          }
        )
        return { version: versionFrom(version), error }
      },
      {
        eventId: `pending-${item.id}-${item.version}`,
        itemId: item.id,
        fromTitle,
        toDepartmentId: departmentId,
        createdAt: new Date().toISOString(),
      }
    )
  }

  function onReopen(item: WikiMoveItemView) {
    startWrite(
      item,
      {
        ...item,
        status: "todo",
        hubNodeId: null,
        reason: null,
        decisionNote: null,
        decidedBy: null,
        decidedAt: null,
        needsRecheck: false,
        version: item.version + 1,
      },
      "Reopened",
      async () => {
        const supabase = createSupabaseBrowserClient()
        const { data: version, error } = await supabase.rpc(
          "wiki_move_decide",
          {
            p_item_id: item.id,
            p_expected_version: item.version,
            p_action: "reopen",
            p_reason: null,
            p_note: null,
            p_hub_node_id: null,
          }
        )
        return { version: versionFrom(version), error }
      }
    )
  }

  const departmentOptions = wikiMoveDepartmentFilterOptions(
    occupiedDepartmentIds
      ? [
          ...occupiedDepartmentIds.map((departmentId) => ({ departmentId })),
          // A send updates the row before the next server read, so the new
          // team has to show up in this list immediately.
          ...items.map((item) => ({ departmentId: item.departmentId })),
        ]
      : items,
    departments,
    filters.dept
  )

  return (
    <TooltipProvider delayDuration={300} skipDelayDuration={400} disableHoverableContent>
      <section className="mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-5 px-4 py-6 sm:px-6 md:px-8 md:py-8">
        <h1 className="text-4xl font-bold">Wiki move</h1>

        <div className="flex flex-wrap items-end gap-3">
          <FilterSelect
            id="wiki-move-dept"
            label="Department"
            value={filters.dept}
            onValueChange={(dept) => {
              searchDirty.current = false
              commitFilters({ ...filters, dept })
            }}
            options={departmentOptions.map((option) => ({
              value: option.id,
              label: option.title,
            }))}
          />
          <FilterSelect
            id="wiki-move-status"
            label="Status"
            value={filters.status}
            onValueChange={(status) => {
              searchDirty.current = false
              commitFilters({
                ...filters,
                status: status as WikiMoveFilters["status"],
              })
            }}
            options={STATUS_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
            }))}
          />
          <div className="grid w-full min-w-0 gap-1.5 sm:min-w-44 sm:flex-1">
            <Label htmlFor="wiki-move-search">Search</Label>
            <Input
              id="wiki-move-search"
              value={filters.q}
              placeholder="Search titles"
              onChange={(event) => {
                const q = event.target.value
                commitFilters(
                  { ...filters, q },
                  searchDirty.current ? "replace" : "push"
                )
                searchDirty.current = true
              }}
              onBlur={() => {
                searchDirty.current = false
              }}
            />
          </div>
        </div>

        <p id="wiki-move-progress" className="text-sm">
          {progressText}
        </p>

        {conflict ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {conflict}
          </p>
        ) : null}

        {!departmentReady ? null : groups.length === 0 ? (
          <EmptyState
            filters={filters}
            departmentLabel={departmentLabel}
            onShowDone={() => commitFilters({ ...filters, status: "done" })}
          />
        ) : (
          <div className="min-w-0 space-y-6">
            {groups.map((group) => (
              <section key={group.page} className="min-w-0 space-y-1">
                <h2 className="truncate text-sm font-medium text-muted-foreground">
                  {group.page}
                </h2>
                <ul className="divide-y rounded-lg border">
                  {group.items.map((item) => (
                    <WikiMoveRow
                      key={item.id}
                      item={item}
                      names={names}
                      nodes={nodes}
                      movedIn={
                        movedInByItem.get(
                          `${item.id}:${item.departmentId ?? ""}`
                        ) ?? null
                      }
                      pending={pendingIds.has(item.id)}
                      onOpen={(kind, event) => {
                        markOpener(event)
                        setDialog({ kind, item })
                      }}
                      onReopen={() => onReopen(item)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}

        <WikiMoveDialogs
          dialog={dialog}
          departments={departments}
          pickerNodes={nodes}
          hubNodes={[...nodes, ...archivedNodes]}
          pending={dialog ? pendingIds.has(dialog.item.id) : false}
          onClose={() => setDialog(null)}
          onMoved={onMoved}
          onNotNeeded={onNotNeeded}
          onReassign={onReassign}
        />
      </section>
    </TooltipProvider>
  )
}

function parseFromWindow(
  params: URLSearchParams,
  departmentIds: readonly string[]
) {
  return parseWikiMoveFilters(params, { departmentIds })
}

function FilterSelect({
  id,
  label,
  value,
  options,
  onValueChange,
}: {
  id: string
  label: string
  value: string
  options: { value: string; label: string }[]
  onValueChange: (value: string) => void
}) {
  const selected = options.find((option) => option.value === value)
  return (
    <div className="grid w-full min-w-0 gap-1.5 sm:min-w-44 sm:flex-1">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger
          id={id}
          className="w-full text-left *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:flex-1 *:data-[slot=select-value]:text-left"
        >
          <SelectValue>{selected?.label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function EmptyState({
  filters,
  departmentLabel,
  onShowDone,
}: {
  filters: WikiMoveFilters
  departmentLabel: string
  onShowDone: () => void
}) {
  if (!filters.q && filters.status === "todo") {
    return (
      <div className="rounded-lg border border-dashed p-6 text-sm">
        <p>Nothing left for {departmentLabel}.</p>
        <Button
          type="button"
          variant="outline"
          className="mt-3"
          onClick={onShowDone}
        >
          Show done
        </Button>
      </div>
    )
  }
  return (
    <div className="rounded-lg border border-dashed p-6 text-sm">
      <p>No matches.</p>
    </div>
  )
}

function WikiMoveRow({
  item,
  names,
  nodes,
  movedIn,
  pending,
  onOpen,
  onReopen,
}: {
  item: WikiMoveItemView
  names: Record<string, string>
  nodes: WikiNodeRow[]
  movedIn: WikiMoveReassignment | null
  pending: boolean
  onOpen: (
    kind: WikiMoveDialogRequest["kind"],
    event: React.MouseEvent<HTMLButtonElement>
  ) => void
  onReopen: () => void
}) {
  const href = wikiMoveExternalHref(item.url)
  const sourceTag = wikiMoveSourceTag(item.source)
  const hub = item.hubNodeId ? hubLink(nodes, item.hubNodeId) : null
  const done = item.status !== "todo"

  return (
    <li
      className={`flex min-w-0 items-center gap-2 px-3 py-3 ${done ? "bg-muted/40" : ""}`}
    >
      <TypeIcon itemType={item.itemType} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-start gap-2">
          {href ? (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="line-clamp-2 min-w-0 font-medium underline-offset-4 hover:underline"
            >
              <span>{item.title}</span>
              <ExternalLink className="ml-1 inline size-3.5" aria-hidden />
              <span className="sr-only"> (opens in new tab)</span>
            </a>
          ) : (
            <p className="line-clamp-2 min-w-0 font-medium">
              <span>{item.title}</span>{" "}
              <span className="font-normal text-muted-foreground">
                Link unavailable
              </span>
            </p>
          )}
          {sourceTag ? (
            <span className="rounded-full border px-2 py-0.5 text-xs">
              {sourceTag}
            </span>
          ) : null}
        </div>
        <p className="text-sm break-words text-muted-foreground">
          {wikiMoveMetaLine(item)}
        </p>
        {item.note ? (
          <p className="text-sm break-words text-muted-foreground">
            {item.note}
          </p>
        ) : null}
        {item.departmentId === null && item.departmentTitle ? (
          <p className="text-sm text-muted-foreground">
            Unassigned (was {item.departmentTitle})
          </p>
        ) : null}
        {item.missingFromCrawl ? (
          <p>
            <span className="inline-flex rounded-full border px-2 py-0.5 text-xs font-medium">
              Missing from the latest crawl
            </span>
          </p>
        ) : null}
        {movedIn ? (
          <p className="text-sm text-muted-foreground">
            Transferred from {movedIn.fromTitle || "Unassigned"} ·{" "}
            {formatWikiMoveDate(movedIn.createdAt)}
          </p>
        ) : null}
        {done ? (
          <div className="space-y-1 text-sm">
            {item.status === "moved" ? (
              <p>
                Transferred
                {hub ? (
                  <>
                    {" "}
                    <Link
                      href={hub.href}
                      className="underline underline-offset-4"
                    >
                      {hub.title}
                    </Link>
                  </>
                ) : null}
              </p>
            ) : (
              <p className="break-words">
                {wikiMoveReasonLabel(item.reason)}
                {item.decisionNote ? ` · ${item.decisionNote}` : ""}
              </p>
            )}
            <p className="text-muted-foreground">
              by{" "}
              {item.decidedBy
                ? (names[item.decidedBy] ?? "Unknown")
                : "Unknown"}
              {item.decidedAt ? ` · ${formatWikiMoveDate(item.decidedAt)}` : ""}
            </p>
            {item.needsRecheck ? (
              <p>
                <span className="inline-flex rounded-full border px-2 py-0.5 text-xs font-medium">
                  Changed since decided
                </span>
              </p>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {done ? (
          <Button
            type="button"
            variant="outline"
            className="h-10 sm:h-9"
            disabled={pending}
            aria-label={`Change: ${item.title}`}
            onClick={onReopen}
          >
            Change
          </Button>
        ) : (
          <TooltipProvider delayDuration={300} skipDelayDuration={400} disableHoverableContent>
            <IconAction
              label={`Transferred to Hub: ${item.title}`}
              tooltip="Transferred to Hub"
              disabled={pending}
              onClick={(event) => onOpen("moved", event)}
            >
              <Check />
            </IconAction>
            <IconAction
              label={`Not needed: ${item.title}`}
              tooltip="Not needed"
              disabled={pending}
              onClick={(event) => onOpen("not_needed", event)}
            >
              <X />
            </IconAction>
            <IconAction
              label={`Send to another team: ${item.title}`}
              tooltip="Send to another team"
              disabled={pending}
              onClick={(event) => onOpen("reassign", event)}
            >
              <ArrowRightLeft />
            </IconAction>
          </TooltipProvider>
        )}
      </div>
    </li>
  )
}

function IconAction({
  label,
  tooltip,
  disabled,
  onClick,
  children,
}: {
  label: string
  tooltip: string
  disabled: boolean
  onClick: (event: React.MouseEvent<HTMLButtonElement>) => void
  children: React.ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="size-10 sm:size-9"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent
        side="top"
        sideOffset={6}
        className="data-[state=closed]:hidden data-closed:animate-none"
      >
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

function hubLink(nodes: readonly WikiNodeRow[], nodeId: string) {
  const node = nodes.find((item) => item.id === nodeId)
  if (!node || node.type !== "page" || node.status === "archived") return null
  if (!isUnarchivedWikiBranch([...nodes], node)) return null
  const breadcrumbs = buildWikiBreadcrumbs([...nodes], node)
  if (!breadcrumbs.length || breadcrumbs[0]?.parent_id !== null) return null
  return {
    title: node.title,
    href: `/wiki/${buildNumericWikiPath([...nodes], node)}`,
  }
}
