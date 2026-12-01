"use client"

import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Field,
  FieldDescription,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { WikiMovePicker } from "@/components/wiki/wiki-move-picker"
import { WIKI_MOVE_REASONS, type WikiMoveReason } from "@/lib/wiki-move"
import type { WikiNodeRow } from "@/lib/wiki"
import {
  resolvePastedHubPage,
  WIKI_MOVE_UNASSIGNED,
  type WikiMoveDepartmentOption,
  type WikiMoveItemView,
} from "@/lib/wiki-move-view"

const sheetClassName =
  "top-auto bottom-0 left-0 max-h-[90dvh] w-full max-w-full translate-x-0 translate-y-0 overflow-x-hidden overflow-y-auto rounded-b-none sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[min(92vw,44rem)] sm:max-w-[44rem] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl"

export type WikiMoveDialogRequest = {
  kind: "moved" | "not_needed" | "reassign"
  item: WikiMoveItemView
}

export function WikiMoveDialogs({
  dialog,
  departments,
  pickerNodes,
  hubNodes,
  pending,
  onClose,
  onMoved,
  onNotNeeded,
  onReassign,
}: {
  dialog: WikiMoveDialogRequest | null
  departments: readonly WikiMoveDepartmentOption[]
  pickerNodes: WikiNodeRow[]
  hubNodes: WikiNodeRow[]
  pending: boolean
  onClose: () => void
  onMoved: (item: WikiMoveItemView, hubNodeId: string | null) => void
  onNotNeeded: (
    item: WikiMoveItemView,
    reason: WikiMoveReason,
    note: string | null
  ) => void
  onReassign: (
    item: WikiMoveItemView,
    departmentId: string | null,
    note: string | null
  ) => void
}) {
  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent
        showCloseButton={false}
        className={sheetClassName}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          const opener = document.querySelector<HTMLElement>(
            "[data-wiki-move-opener='true']"
          )
          opener?.focus()
          opener?.removeAttribute("data-wiki-move-opener")
        }}
      >
        {dialog?.kind === "moved" ? (
          <MovedDialog
            key={dialog.item.id}
            item={dialog.item}
            pickerNodes={pickerNodes}
            hubNodes={hubNodes}
            pending={pending}
            onClose={onClose}
            onMoved={onMoved}
          />
        ) : null}
        {dialog?.kind === "not_needed" ? (
          <NotNeededDialog
            key={dialog.item.id}
            item={dialog.item}
            pending={pending}
            onClose={onClose}
            onNotNeeded={onNotNeeded}
          />
        ) : null}
        {dialog?.kind === "reassign" ? (
          <ReassignDialog
            key={dialog.item.id}
            item={dialog.item}
            departments={departments}
            pending={pending}
            onClose={onClose}
            onReassign={onReassign}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function MovedDialog({
  item,
  pickerNodes,
  hubNodes,
  pending,
  onClose,
  onMoved,
}: {
  item: WikiMoveItemView
  pickerNodes: WikiNodeRow[]
  hubNodes: WikiNodeRow[]
  pending: boolean
  onClose: () => void
  onMoved: (item: WikiMoveItemView, hubNodeId: string | null) => void
}) {
  const [hubId, setHubId] = React.useState<string | null>(null)
  const [paste, setPaste] = React.useState("")
  const [pasteError, setPasteError] = React.useState<string | null>(null)

  function validatePaste(value: string) {
    const trimmed = value.trim()
    if (!trimmed) {
      setPasteError(null)
      return null
    }
    const origin = window.location.origin
    const result = resolvePastedHubPage(trimmed, origin, hubNodes)
    if (!result.ok) {
      setPasteError(result.error)
      return null
    }
    setPasteError(null)
    setHubId(result.nodeId)
    return result.nodeId
  }

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (pending) return
    const trimmed = paste.trim()
    if (!trimmed) {
      onMoved(item, hubId)
      return
    }
    const resolved = validatePaste(trimmed)
    if (!resolved) return
    onMoved(item, resolved)
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Transferred to Hub</DialogTitle>
        <DialogDescription>
          Optional: choose the Hub page this replaced. {item.title}
        </DialogDescription>
      </DialogHeader>
      <WikiMovePicker
        nodes={pickerNodes}
        includePages
        autoFocus
        selectedTargetId={hubId}
        className="h-52 sm:h-[420px]"
        onSelectedTargetChange={(targetId) => {
          setHubId(targetId)
          setPaste("")
          setPasteError(null)
        }}
      />
      <Field>
        <Label htmlFor="wiki-move-hub-url">Or paste a Hub link</Label>
        <Input
          id="wiki-move-hub-url"
          value={paste}
          placeholder="https://…/wiki/…"
          aria-invalid={pasteError ? true : undefined}
          aria-describedby={pasteError ? "wiki-move-hub-url-error" : undefined}
          onChange={(event) => {
            setPaste(event.target.value)
            if (pasteError) validatePaste(event.target.value)
          }}
          onBlur={() => {
            if (paste.trim()) validatePaste(paste)
          }}
        />
        {pasteError ? (
          <p
            id="wiki-move-hub-url-error"
            role="alert"
            className="text-sm text-destructive"
          >
            {pasteError}
          </p>
        ) : (
          <FieldDescription>
            Leave this blank if there is no Hub page yet.
          </FieldDescription>
        )}
      </Field>
      <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={pending}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={pending || Boolean(paste.trim() && pasteError)}
        >
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}

function NotNeededDialog({
  item,
  pending,
  onClose,
  onNotNeeded,
}: {
  item: WikiMoveItemView
  pending: boolean
  onClose: () => void
  onNotNeeded: (
    item: WikiMoveItemView,
    reason: WikiMoveReason,
    note: string | null
  ) => void
}) {
  const [reason, setReason] = React.useState<WikiMoveReason | null>(null)
  const [note, setNote] = React.useState("")
  const noteMissing = reason === "other" && note.trim().length === 0

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (pending || !reason || noteMissing) return
    onNotNeeded(item, reason, note.trim() ? note.trim() : null)
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Not needed</DialogTitle>
        <DialogDescription>{item.title}</DialogDescription>
      </DialogHeader>
      <FieldSet>
        <FieldLegend>Reason</FieldLegend>
        <div className="grid gap-2">
          {WIKI_MOVE_REASONS.map((entry) => (
            <label key={entry.code} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="wiki-move-reason"
                value={entry.code}
                className="mt-0.5 size-4"
                checked={reason === entry.code}
                onChange={() => setReason(entry.code)}
              />
              <span>
                {entry.code === "other" ? "Other (note required)" : entry.label}
              </span>
            </label>
          ))}
        </div>
      </FieldSet>
      <Field>
        <Label htmlFor="wiki-move-reason-note">Note</Label>
        <textarea
          id="wiki-move-reason-note"
          value={note}
          rows={3}
          maxLength={1000}
          required={reason === "other"}
          aria-required={reason === "other"}
          onChange={(event) => setNote(event.target.value)}
          className="block w-full rounded-lg border bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <FieldDescription>
          {reason === "other" ? "Required for Other." : "Optional."}
        </FieldDescription>
      </Field>
      <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={pending}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={pending || !reason || noteMissing}>
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}

function ReassignDialog({
  item,
  departments,
  pending,
  onClose,
  onReassign,
}: {
  item: WikiMoveItemView
  departments: readonly WikiMoveDepartmentOption[]
  pending: boolean
  onClose: () => void
  onReassign: (
    item: WikiMoveItemView,
    departmentId: string | null,
    note: string | null
  ) => void
}) {
  const current = item.departmentId ?? WIKI_MOVE_UNASSIGNED
  const [target, setTarget] = React.useState("")
  const [note, setNote] = React.useState("")
  const choices = [
    { id: WIKI_MOVE_UNASSIGNED, title: "Unassigned" },
    ...departments.map((department) => ({
      id: department.id,
      title: department.title,
    })),
  ]

  function submit(event: React.FormEvent) {
    event.preventDefault()
    if (pending || !target || target === current) return
    onReassign(
      item,
      target === WIKI_MOVE_UNASSIGNED ? null : target,
      note.trim() ? note.trim() : null
    )
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Send to another team</DialogTitle>
        <DialogDescription>{item.title}</DialogDescription>
      </DialogHeader>
      <Field>
        <Label htmlFor="wiki-move-team">Department</Label>
        <Select value={target} onValueChange={setTarget}>
          <SelectTrigger
            id="wiki-move-team"
            className="w-full text-left *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:flex-1 *:data-[slot=select-value]:text-left"
          >
            <SelectValue placeholder="Choose a team">
              {target
                ? choices.find((choice) => choice.id === target)?.title
                : undefined}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {choices.map((choice) => {
              const isCurrent = choice.id === current
              return (
                <SelectItem
                  key={choice.id}
                  value={choice.id}
                  disabled={isCurrent}
                >
                  {isCurrent ? `Now: ${choice.title}` : choice.title}
                </SelectItem>
              )
            })}
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <Label htmlFor="wiki-move-team-note">Note</Label>
        <textarea
          id="wiki-move-team-note"
          value={note}
          rows={3}
          maxLength={1000}
          onChange={(event) => setNote(event.target.value)}
          className="block w-full rounded-lg border bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        />
        <FieldDescription>Optional.</FieldDescription>
      </Field>
      <DialogFooter className="flex-col-reverse gap-2 sm:flex-row">
        <Button
          type="button"
          variant="outline"
          onClick={onClose}
          disabled={pending}
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={pending || !target || target === current}
        >
          Save
        </Button>
      </DialogFooter>
    </form>
  )
}
