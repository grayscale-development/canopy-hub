"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Button } from "@/components/ui/button"
import { sendMessage } from "../actions"
import { generateSuggestion } from "../suggestion-actions"

type Suggestion = Awaited<ReturnType<typeof generateSuggestion>>
export function Conversation({
  partId,
  ticketId,
  initialSuggestion,
  refreshSuggestion,
  children,
}: {
  partId: string
  ticketId: number
  initialSuggestion: Suggestion
  refreshSuggestion: boolean
  children: React.ReactNode
}) {
  const router = useRouter()
  const [suggestion, setSuggestion] = useState(initialSuggestion)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [body, setBody] = useState("")
  const [kind, setKind] = useState("public_reply")
  const [usingSuggestion, setUsingSuggestion] = useState(false)
  const [pending, setPending] = useState(false)
  const reply = useRef<HTMLTextAreaElement>(null)
  const appliedSuggestion = useRef<string | null>(null)
  useEffect(() => {
    if (!refreshSuggestion) return
    let cancelled = false
    generateSuggestion(partId, ticketId).then(
      (result) => {
        if (!cancelled && !appliedSuggestion.current) setSuggestion(result)
      },
      () => {} // The server-rendered suggestion remains available.
    )
    return () => {
      cancelled = true
    }
  }, [partId, ticketId, refreshSuggestion])
  function applySuggestion(focus: boolean) {
    if (!suggestion) return
    setBody(suggestion.body)
    setKind("public_reply")
    setUsingSuggestion(true)
    appliedSuggestion.current = suggestion.body
    setNotice("")
    if (focus) reply.current?.focus()
  }
  async function submit(form: FormData) {
    setPending(true)
    setError("")
    setNotice("")
    if (usingSuggestion && kind === "public_reply" && appliedSuggestion.current)
      form.set("suggestion_body", appliedSuggestion.current)
    try {
      const result = await sendMessage(partId, ticketId, form)
      setBody("")
      setUsingSuggestion(false)
      appliedSuggestion.current = null
      setNotice(
        result.learned
          ? "Saved. Help Desk will use your wording next time."
          : "Saved."
      )
      router.refresh()
    } catch {
      setError("Could not save your reply. Please try again.")
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <section
        aria-label="Suggested reply"
        className="mt-5 rounded-lg border bg-muted/30 p-4 text-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-medium">Suggested reply</h2>
          {suggestion && (
            <div className="flex gap-2">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={pending}
                onClick={() => applySuggestion(false)}
              >
                Use
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={pending}
                onClick={() => applySuggestion(true)}
              >
                Edit
              </Button>
            </div>
          )}
        </div>
        <p className="mt-3 whitespace-pre-wrap">
          {suggestion.body}
        </p>
        {suggestion?.attribution && (
          <p className="mt-2 text-xs text-muted-foreground">
            Learned from {suggestion.attribution.authorName}&apos;s edit on #
            {suggestion.attribution.ticketNumber}
          </p>
        )}
      </section>
      {children}
      <form
        action={submit}
        className="mt-4 rounded-lg border bg-background p-4"
      >
        <h2 className="font-medium">Reply or note</h2>
        <label htmlFor="reply-kind" className="sr-only">
          Reply visibility
        </label>
        <select
          name="kind"
          id="reply-kind"
          value={kind}
          disabled={pending}
          onChange={(event) => {
            setKind(event.target.value)
            if (event.target.value !== "public_reply") {
              setUsingSuggestion(false)
              appliedSuggestion.current = null
            }
          }}
          className="mt-3 h-10 w-full rounded-lg border bg-background px-2 text-sm"
        >
          <option value="public_reply">Public reply</option>
          <option value="internal_note">Internal note</option>
        </select>
        <label htmlFor="reply-body" className="sr-only">
          Reply or note
        </label>
        <textarea
          ref={reply}
          id="reply-body"
          name="body"
          value={body}
          disabled={pending}
          onChange={(event) => setBody(event.target.value)}
          required
          maxLength={10000}
          placeholder="Write a public reply or an internal note."
          className="mt-3 min-h-28 w-full rounded-lg border bg-background p-3 text-sm"
        />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <div role="status" className="text-sm text-muted-foreground">
            {notice}
          </div>
          <Button type="submit" size="sm" disabled={pending}>
            {pending ? "Saving…" : "Send"}
          </Button>
        </div>
        {error && (
          <p role="alert" className="mt-2 text-sm text-destructive">
            {error}
          </p>
        )}
      </form>
    </>
  )
}
