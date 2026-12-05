import { createHmac, timingSafeEqual } from "node:crypto"

export interface WikiPreviewFileClaim {
  fileName: string
  contentType: string
  sizeBytes: number
  sha256: string
}

export interface WikiPreviewClaim {
  userId: string
  targetPageId: string
  baseRevisionId: string | null
  mode: "update" | "replace"
  sourcePageId: string | null
  sourceRevisionId?: string | null
  /** Set on new previews so an in-place autosave cannot hide behind the same revision id. */
  baseContentVersion?: number | null
  sourceContentVersion?: number | null
  reviewedFile?: WikiPreviewFileClaim | null
  blocks: unknown[]
}

function signingKey() {
  return (
    process.env.WIKI_PREVIEW_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ""
  )
}

export function signWikiPreview(claim: WikiPreviewClaim) {
  const key = signingKey()
  if (!key) {
    throw new Error("Preview signing is not configured.")
  }
  const signedPreview = JSON.stringify(claim)
  const previewSignature = createHmac("sha256", key)
    .update(signedPreview)
    .digest("base64url")
  return { signedPreview, previewSignature }
}

export function readSignedWikiPreview(
  signedPreview: string,
  previewSignature: string
): WikiPreviewClaim {
  const key = signingKey()
  if (!key) {
    throw new Error("Preview signing is not configured.")
  }
  const expected = createHmac("sha256", key)
    .update(signedPreview)
    .digest("base64url")
  const actualBuffer = Buffer.from(previewSignature)
  const expectedBuffer = Buffer.from(expected)
  if (
    actualBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(actualBuffer, expectedBuffer)
  ) {
    throw new Error("This review does not match. Look again before saving.")
  }
  let parsed: Partial<WikiPreviewClaim>
  try {
    parsed = JSON.parse(signedPreview) as Partial<WikiPreviewClaim>
  } catch {
    throw new Error("This review does not match. Look again before saving.")
  }
  if (
    !parsed ||
    typeof parsed.userId !== "string" ||
    typeof parsed.targetPageId !== "string" ||
    (parsed.baseRevisionId !== null &&
      typeof parsed.baseRevisionId !== "string") ||
    (parsed.mode !== "update" && parsed.mode !== "replace") ||
    (parsed.sourcePageId !== null && typeof parsed.sourcePageId !== "string") ||
    (parsed.sourcePageId !== null &&
      typeof parsed.sourceRevisionId !== "string") ||
    (parsed.sourcePageId === null &&
      parsed.sourceRevisionId !== undefined &&
      parsed.sourceRevisionId !== null) ||
    !isOptionalContentVersion(parsed.baseContentVersion) ||
    !isOptionalContentVersion(parsed.sourceContentVersion) ||
    (parsed.reviewedFile !== undefined &&
      parsed.reviewedFile !== null &&
      !isReviewedFileClaim(parsed.reviewedFile)) ||
    !Array.isArray(parsed.blocks)
  ) {
    throw new Error("This review does not match. Look again before saving.")
  }
  return {
    userId: parsed.userId,
    targetPageId: parsed.targetPageId,
    baseRevisionId: parsed.baseRevisionId ?? null,
    mode: parsed.mode,
    sourcePageId: parsed.sourcePageId ?? null,
    sourceRevisionId: parsed.sourceRevisionId ?? null,
    baseContentVersion:
      typeof parsed.baseContentVersion === "number" ? parsed.baseContentVersion : null,
    sourceContentVersion:
      typeof parsed.sourceContentVersion === "number" ? parsed.sourceContentVersion : null,
    reviewedFile: parsed.reviewedFile ?? null,
    blocks: parsed.blocks,
  }
}

function isOptionalContentVersion(value: unknown) {
  return (
    value == null ||
    (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
  )
}

function isReviewedFileClaim(value: unknown): value is WikiPreviewFileClaim {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false
  }
  const record = value as Record<string, unknown>
  return (
    typeof record.fileName === "string" &&
    typeof record.contentType === "string" &&
    typeof record.sizeBytes === "number" &&
    Number.isSafeInteger(record.sizeBytes) &&
    record.sizeBytes >= 0 &&
    typeof record.sha256 === "string" &&
    /^[a-f0-9]{64}$/.test(record.sha256)
  )
}
