import { describe, expect, it } from "vitest"

import { CANOPY_WIKI_URL, getHelpfulResourceLinks } from "@/lib/home-resources"

describe("getHelpfulResourceLinks", () => {
  it("links every user to the Hub wiki", () => {
    const [wikiLink] = getHelpfulResourceLinks()

    expect(wikiLink).toMatchObject({
      href: "/wiki/1",
      external: false,
    })
    expect(CANOPY_WIKI_URL).toBe("/wiki/1")
  })
})
