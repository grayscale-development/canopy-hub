export interface HelpDeskCorrection {
  type: string
  subject: string
  requesterName: string
  sentText: string
  authorName: string
  ticketNumber: number
  createdAt: string
}

function terms(value: string) {
  return new Set(
    (value.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter(
      (word) => word.length >= 4
    )
  )
}

function isSimilarSubject(left: string, right: string) {
  const leftTerms = terms(left)
  const rightTerms = terms(right)
  const overlap = [...leftTerms].filter((word) => rightTerms.has(word)).length
  return (
    overlap >= 2 && overlap / Math.max(leftTerms.size, rightTerms.size) >= 0.5
  )
}

export function matchingCorrections(
  corrections: HelpDeskCorrection[],
  type: string,
  subject: string
) {
  return corrections
    .filter(
      (correction) =>
        (type.trim() !== "" &&
          correction.type.trim().toLowerCase() === type.trim().toLowerCase()) ||
        isSimilarSubject(correction.subject, subject)
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

function adaptRequester(text: string, from: string, to: string) {
  const source = from.trim()
  const target = to.trim()
  if (!source || !target) return text
  const sourceFirst = source.split(/\s+/)[0]
  const targetFirst = target.split(/\s+/)[0]
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const pattern = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${escape(source)}|${escape(sourceFirst)})(?![\\p{L}\\p{N}])`,
    "giu"
  )
  return text.replace(pattern, (match) =>
    match.toLowerCase() === source.toLowerCase() ? target : targetFirst
  )
}

export function fallbackSuggestion({
  corrections,
  type,
  subject,
  requesterName,
  storedSuggestion,
}: {
  corrections: HelpDeskCorrection[]
  type: string
  subject: string
  requesterName: string
  storedSuggestion: string
}) {
  const correction = matchingCorrections(corrections, type, subject)[0]
  if (!correction) return { body: storedSuggestion, attribution: null }
  return {
    body: adaptRequester(
      correction.sentText,
      correction.requesterName,
      requesterName
    ),
    attribution: {
      authorName: correction.authorName,
      ticketNumber: correction.ticketNumber,
    },
  }
}

export function wasSuggestionEdited(suggestion: string, sent: string) {
  return suggestion.trim() !== sent.trim()
}

export function suggestionPrompt({
  corrections,
  type,
  subject,
  requesterName,
  wiki,
  thread,
}: {
  corrections: HelpDeskCorrection[]
  type: string
  subject: string
  requesterName: string
  wiki: string[]
  thread: string[]
}) {
  const examples = matchingCorrections(corrections, type, subject).slice(0, 5)
  return [
    `Ticket subject: ${subject}\nType: ${type}\nRequester: ${requesterName}`,
    `Prior agent corrections (newest first):\n${examples.map((item) => item.sentText).join("\n---\n") || "None"}`,
    `Relevant wiki text:\n${wiki.join("\n---\n") || "None"}`,
    `Ticket thread:\n${thread.join("\n---\n") || "None"}`,
  ].join("\n\n")
}
