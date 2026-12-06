import { describe, expect, it } from "vitest"

import {
  fallbackSuggestion,
  matchingCorrections,
  suggestionPrompt,
  wasSuggestionEdited,
  type HelpDeskCorrection,
} from "@/lib/help-desk-suggestions"

const correction: HelpDeskCorrection = {
  type: "Garnishment",
  subject: "Wage garnishment packet — Jordan Hale",
  requesterName: "Jordan Hale",
  sentText:
    "Hi Jordan, please upload the packet in the employee portal. HR will confirm within 1 business day.",
  authorName: "Maya Hart",
  ticketNumber: 1001,
  createdAt: "2026-12-06T10:00:00Z",
}

describe("Help Desk suggestion fallback", () => {
  it("adapts the most recent relevant edit and attributes it", () => {
    expect(
      fallbackSuggestion({
        corrections: [correction],
        type: "Garnishment",
        subject: "Wage garnishment packet — Riley Chen",
        requesterName: "Riley Chen",
        storedSuggestion: "Original",
      })
    ).toEqual({
      body: "Hi Riley, please upload the packet in the employee portal. HR will confirm within 1 business day.",
      attribution: { authorName: "Maya Hart", ticketNumber: 1001 },
    })
  })

  it("uses the stored suggestion when no correction matches", () => {
    expect(
      fallbackSuggestion({
        corrections: [correction],
        type: "Laptop",
        subject: "New laptop setup",
        requesterName: "Riley Chen",
        storedSuggestion: "Original",
      })
    ).toEqual({ body: "Original", attribution: null })
  })

  it("orders matching edits newest first and supplies wiki and thread context", () => {
    const old = {
      ...correction,
      sentText: "Earlier",
      createdAt: "2026-12-05T10:00:00Z",
    }
    expect(
      matchingCorrections([old, correction], "Garnishment", "").map(
        (item) => item.sentText
      )
    ).toEqual([correction.sentText, "Earlier"])
    const prompt = suggestionPrompt({
      corrections: [old, correction],
      type: "Garnishment",
      subject: "Packet",
      requesterName: "Riley Chen",
      wiki: ["Portal instructions"],
      thread: ["Where do I upload?"],
    })
    expect(prompt.indexOf(correction.sentText)).toBeLessThan(
      prompt.indexOf("Earlier")
    )
    expect(prompt).toContain("Portal instructions")
    expect(prompt).toContain("Where do I upload?")
  })

  it("records substantive edits without recording surrounding whitespace", () => {
    expect(wasSuggestionEdited("Please upload.", " Please upload. ")).toBe(
      false
    )
    expect(
      wasSuggestionEdited("Please upload.", "Please upload in the portal.")
    ).toBe(true)
  })
})
