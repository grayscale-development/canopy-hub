export const WIKI_MOVE_URL_ALLOWLIST =
  /^https:\/\/(drive|docs|sites)\.google\.com\/|^https:\/\/(www\.)?youtube\.com\/|^https:\/\/youtu\.be\/|^https:\/\/forms\.gle\/|^https:\/\/(www\.)?canva\.com\/|^https:\/\/canva\.link\/|^https:\/\/canopymortgage\.my\.canva\.site\/|^https:\/\/(www\.)?loom\.com\//

export const WIKI_MOVE_URL_ALLOWLIST_SQL =
  "^https://(drive|docs|sites)\\.google\\.com/|^https://(www\\.)?youtube\\.com/|^https://youtu\\.be/|^https://forms\\.gle/|^https://(www\\.)?canva\\.com/|^https://canva\\.link/|^https://canopymortgage\\.my\\.canva\\.site/|^https://(www\\.)?loom\\.com/"

export const WIKI_MOVE_SOURCES = [
  "training_wiki",
  "canva_marketing",
  "reverse_wiki",
] as const

export type WikiMoveSource = (typeof WIKI_MOVE_SOURCES)[number]

export const WIKI_MOVE_CSV_SOURCE: Record<string, WikiMoveSource> = {
  "training wiki": "training_wiki",
  "Canva marketing": "canva_marketing",
  "Reverse wiki": "reverse_wiki",
}

export const WIKI_MOVE_REASONS = [
  { code: "outdated", label: "Outdated or no longer accurate" },
  { code: "duplicate", label: "Duplicate of another item" },
  { code: "already_in_hub", label: "Already covered in the Hub" },
  { code: "not_used", label: "Not used by the team anymore" },
  {
    code: "belongs_elsewhere",
    label: "Belongs somewhere else (not the wiki)",
  },
  { code: "empty_or_broken", label: "Empty folder or broken link" },
  { code: "other", label: "Other" },
] as const

export type WikiMoveReason = (typeof WIKI_MOVE_REASONS)[number]["code"]

export const STAGING_PROJECT_REF = "lnzxjlsojwwnkqxzhizj"
export const PRODUCTION_PROJECT_REF = "rvwmxbuycfbmntxkovmn"

export function isAllowedWikiMoveUrl(url: string): boolean {
  return WIKI_MOVE_URL_ALLOWLIST.test(url)
}
