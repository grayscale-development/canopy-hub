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
  formatUnreadableProgressNote,
  formatWikiMoveDate,
  formatWikiMoveProgress,
  groupWikiMoveItems,
  parseWikiMoveFilters,
  wikiMoveActionError,
  wikiMoveCsvDocument,
  wikiMoveCsvFilename,
  wikiMoveDepartmentFilterOptions,
  wikiMoveDepartmentLabel,
  wikiMoveExternalHref,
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

const SOURCE_OPTIONS = [
  { value: "all", label: "All sources" },
  { value: "training_wiki", label: "Training wiki" },
  { value: "canva_marketing", label: "Canva marketing" },
  { value: "reverse_wiki", label: "Reverse wiki" },
] as const

const STATUS_OPTIONS = [
  { value: "todo", label: "To do" },
  { value: "done", label: "Done" },
  { value: "recent", label: "Recently moved in" },
  { value: "all", label: "All" },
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
      className="mt-0.5 size-4 shrink-0 text-muted-foreground"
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
  defaultDepartmentId,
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
}) {
  const router = useRouter()
  const [data, setData] = React.useState({
    signature,
    items: initialItems,
    events: initialEvents,
  })
  if (data.signature !== signature) {
    setData({ signature, items: initialItems, events: initialEvents })
  }
  const items = data.items
  const events = data.events
  const [filters, setFilters] = React.useState(initialFilters)
  const [pendingId, setPendingId] = React.useState<string | null>(null)
  const [conflict, setConflict] = React.useState<string | null>(null)
  const [dialog, setDialog] = React.useState<WikiMoveDialogRequest | null>(null)
  const pendingRef = React.useRef(false)
  const searchDirty = React.useRef(false)
  const departmentIdsKey = departmentIds.join("\n")

  React.useEffect(() => {
    const href = wikiMoveSearchHref(filters)
    const current = `${window.location.pathname}${window.location.search}`
    if (current !== href) window.history.replaceState(null, "", href)
    // Canonicalize the shareable URL once. Later edits push their own history.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  React.useEffect(() => {
    function onPop() {
      const params = new URLSearchParams(window.location.search)
      setFilters(parseFromWindow(params, departmentIds, defaultDepartmentId))
      searchDirty.current = false
    }
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
  }, [departmentIdsKey, defaultDepartmentId, departmentIds])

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
  const progress = React.useMemo(
    () => wikiMoveProgressFor(items, filters),
    [items, filters]
  )
  const progressText = formatWikiMoveProgress(progress)
  const unreadableNote = formatUnreadableProgressNote(progress.unreadable)
  const departmentLabel = wikiMoveDepartmentLabel(filters.dept, departments)
  const hubPages = React.useMemo(() => hubPageMap(nodes), [nodes])
  const pending = pendingId !== null

  function commitFilters(
    next: WikiMoveFilters,
    mode: "push" | "replace" = "push"
  ) {
    setFilters(next)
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

  async function run(itemId: string, task: () => Promise<void>) {
    if (pendingRef.current) return
    pendingRef.current = true
    setPendingId(itemId)
    setConflict(null)
    try {
      await task()
    } finally {
      pendingRef.current = false
      setPendingId(null)
    }
  }

  function toastUndo(
    message: string,
    snapshot: WikiMoveItemView,
    eventId: string,
    version: number
  ) {
    toast.success(message, {
      duration: 12000,
      action: {
        label: "Undo",
        onClick: () => {
          void undo(snapshot, eventId, version)
        },
      },
    })
  }

  async function undo(
    snapshot: WikiMoveItemView,
    eventId: string,
    version: number
  ) {
    await run(snapshot.id, async () => {
      const supabase = createSupabaseBrowserClient()
      const { data: nextVersion, error } = await supabase.rpc(
        "wiki_move_undo",
        {
          p_item_id: snapshot.id,
          p_event_id: eventId,
          p_expected_version: version,
        }
      )
      const restored = versionFrom(nextVersion)
      if (error || restored === null) {
        showFailure(error ?? new Error("Could not save that change."))
        return
      }
      setData((current) => ({
        ...current,
        items: current.items.map((item) =>
          item.id === snapshot.id ? { ...snapshot, version: restored } : item
        ),
        events: current.events.filter((event) => event.eventId !== eventId),
      }))
      toast.success("Undone")
    })
  }

  async function finishWrite(
    snapshot: WikiMoveItemView,
    version: number,
    message: string,
    next: WikiMoveItemView,
    extraEvent?: WikiMoveReassignment
  ) {
    // Show the new row before the event read. Undo needs that id, and the
    // toast waits for it. A success does not refetch; focus and conflicts do.
    replaceItem(next)
    setDialog(null)
    const eventId = await latestEventId(snapshot.id)
    if (extraEvent && eventId) {
      setData((current) => ({
        ...current,
        events: [{ ...extraEvent, eventId }, ...current.events],
      }))
    }
    if (eventId) toastUndo(message, snapshot, eventId, version)
    else toast.success(message)
  }

  function onMoved(item: WikiMoveItemView, hubNodeId: string | null) {
    void run(item.id, async () => {
      const supabase = createSupabaseBrowserClient()
      const { data: version, error } = await supabase.rpc("wiki_move_decide", {
        p_item_id: item.id,
        p_expected_version: item.version,
        p_action: "moved",
        p_reason: null,
        p_note: null,
        p_hub_node_id: hubNodeId,
      })
      const saved = versionFrom(version)
      if (error || saved === null) {
        showFailure(error ?? new Error("Could not save that change."))
        return
      }
      await finishWrite(item, saved, "Marked moved", {
        ...item,
        status: "moved",
        hubNodeId,
        reason: null,
        decisionNote: null,
        decidedBy: currentUserId,
        decidedAt: new Date().toISOString(),
        needsRecheck: false,
        version: saved,
      })
    })
  }

  function onNotNeeded(
    item: WikiMoveItemView,
    reason: WikiMoveReason,
    note: string | null
  ) {
    void run(item.id, async () => {
      const supabase = createSupabaseBrowserClient()
      const { data: version, error } = await supabase.rpc("wiki_move_decide", {
        p_item_id: item.id,
        p_expected_version: item.version,
        p_action: "not_needed",
        p_reason: reason,
        p_note: note,
        p_hub_node_id: null,
      })
      const saved = versionFrom(version)
      if (error || saved === null) {
        showFailure(error ?? new Error("Could not save that change."))
        return
      }
      await finishWrite(item, saved, "Marked not needed", {
        ...item,
        status: "not_needed",
        hubNodeId: null,
        reason,
        decisionNote: note,
        decidedBy: currentUserId,
        decidedAt: new Date().toISOString(),
        needsRecheck: false,
        version: saved,
      })
    })
  }

  function onReassign(
    item: WikiMoveItemView,
    departmentId: string | null,
    note: string | null
  ) {
    void run(item.id, async () => {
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
      const saved = versionFrom(version)
      if (error || saved === null) {
        showFailure(error ?? new Error("Could not save that change."))
        return
      }
      const target =
        departmentId === null
          ? "Unassigned"
          : (departments.find((entry) => entry.id === departmentId)?.title ??
            "that team")
      const fromTitle =
        item.departmentId === null
          ? item.departmentTitle || "Unassigned"
          : (departments.find((entry) => entry.id === item.departmentId)
              ?.title ??
            item.departmentTitle ??
            "Unassigned")
      await finishWrite(
        item,
        saved,
        `Sent to ${target}`,
        {
          ...item,
          departmentId,
          departmentTitle: departmentId === null ? null : target,
          version: saved,
        },
        {
          eventId: "pending",
          itemId: item.id,
          fromTitle,
          toDepartmentId: departmentId,
          createdAt: new Date().toISOString(),
        }
      )
    })
  }

  function onReopen(item: WikiMoveItemView) {
    void run(item.id, async () => {
      const supabase = createSupabaseBrowserClient()
      const { data: version, error } = await supabase.rpc("wiki_move_decide", {
        p_item_id: item.id,
        p_expected_version: item.version,
        p_action: "reopen",
        p_reason: null,
        p_note: null,
        p_hub_node_id: null,
      })
      const saved = versionFrom(version)
      if (error || saved === null) {
        showFailure(error ?? new Error("Could not save that change."))
        return
      }
      await finishWrite(item, saved, "Reopened", {
        ...item,
        status: "todo",
        hubNodeId: null,
        reason: null,
        decisionNote: null,
        decidedBy: null,
        decidedAt: null,
        needsRecheck: false,
        version: saved,
      })
    })
  }

  function exportCsv() {
    const csv = wikiMoveCsvDocument(visible, events, {
      departments,
      names,
      hubPages,
    })
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = wikiMoveCsvFilename(departmentLabel)
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  const departmentOptions = wikiMoveDepartmentFilterOptions(
    items,
    departments,
    filters.dept
  )

  return (
    <TooltipProvider>
      <section className="mx-auto flex w-full max-w-[1120px] min-w-0 flex-col gap-6 px-4 py-6 sm:px-6 md:px-8 md:py-10">
        <div className="space-y-3">
          <h1 className="text-4xl font-bold">Wiki move</h1>
          <p className="text-sm text-muted-foreground">
            Open each item, then mark it moved, not needed, or send it to the
            right team.
          </p>
        </div>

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
            id="wiki-move-source"
            label="Source"
            value={filters.source}
            onValueChange={(source) => {
              searchDirty.current = false
              commitFilters({
                ...filters,
                source: source as WikiMoveFilters["source"],
              })
            }}
            options={SOURCE_OPTIONS.map((option) => ({
              value: option.value,
              label: option.label,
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
          <div className="grid w-full gap-1.5 sm:w-56">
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
          <Button type="button" variant="outline" onClick={exportCsv}>
            Export CSV
          </Button>
        </div>

        <div className="space-y-2">
          <p id="wiki-move-progress" className="text-sm">
            {progressText}
          </p>
          {progress.total > 0 ? (
            <div
              role="progressbar"
              aria-labelledby="wiki-move-progress"
              aria-valuemin={0}
              aria-valuemax={progress.total}
              aria-valuenow={progress.done}
              className="h-1 overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full bg-foreground"
                style={{ width: `${(progress.done / progress.total) * 100}%` }}
              />
            </div>
          ) : (
            <div className="h-1 rounded-full bg-muted" />
          )}
          {unreadableNote ? (
            <p className="text-sm text-muted-foreground">{unreadableNote}</p>
          ) : null}
        </div>

        {conflict ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
          >
            {conflict}
          </p>
        ) : null}

        {groups.length === 0 ? (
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
                      pending={pending}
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
          pending={pending}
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
  departmentIds: readonly string[],
  defaultDepartmentId: string
) {
  return parseWikiMoveFilters(params, { departmentIds, defaultDepartmentId })
}

function hubPageMap(nodes: readonly WikiNodeRow[]) {
  const pages: Record<string, string> = {}
  for (const node of nodes) {
    if (node.type !== "page" || node.status === "archived") continue
    if (!isUnarchivedWikiBranch([...nodes], node)) continue
    pages[node.id] = node.title
  }
  return pages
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
    <div className="grid w-full gap-1.5 sm:w-52">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onValueChange}>
        <SelectTrigger
          id={id}
          className="w-full *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:flex-1"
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
      className={`flex min-w-0 items-start gap-2 px-3 py-3 ${done ? "bg-muted/40" : ""}`}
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
            Moved from {movedIn.fromTitle || "Unassigned"} ·{" "}
            {formatWikiMoveDate(movedIn.createdAt)}
          </p>
        ) : null}
        {done ? (
          <div className="space-y-1 text-sm">
            {item.status === "moved" ? (
              <p>
                Moved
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
          <>
            <IconAction
              label={`Mark moved: ${item.title}`}
              disabled={pending}
              onClick={(event) => onOpen("moved", event)}
            >
              <Check />
            </IconAction>
            <IconAction
              label={`Not needed: ${item.title}`}
              disabled={pending}
              onClick={(event) => onOpen("not_needed", event)}
            >
              <X />
            </IconAction>
            <IconAction
              label={`Send to another team: ${item.title}`}
              disabled={pending}
              onClick={(event) => onOpen("reassign", event)}
            >
              <ArrowRightLeft />
            </IconAction>
          </>
        )}
      </div>
    </li>
  )
}

function IconAction({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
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
      <TooltipContent className="data-[state=closed]:hidden">
        {label}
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
