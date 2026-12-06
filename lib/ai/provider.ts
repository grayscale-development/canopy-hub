import "server-only"

import OpenAI from "openai"
import type { ResponseCreateParamsNonStreaming } from "openai/resources/responses/responses"

interface AgentResponseRequestOptions {
  signal?: AbortSignal | null
}

function getOpenAIClient() {
  if (!process.env.OPENAI_API_KEY) {
    throw new Error("Missing OPENAI_API_KEY.")
  }

  return new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
}

function getEmbeddingConfig() {
  const dimensions = Number.parseInt(
    process.env.OPENAI_EMBEDDING_DIMENSIONS ?? "1536",
    10
  )

  return {
    model: process.env.OPENAI_EMBEDDING_MODEL ?? "text-embedding-3-small",
    dimensions: Number.isFinite(dimensions) ? dimensions : 1536,
  }
}

export function getChatModel() {
  const model = process.env.OPENAI_CHAT_MODEL?.trim()
  if (!model) {
    throw new Error("Missing OPENAI_CHAT_MODEL.")
  }
  return model
}

export function hasChatProvider() {
  const model = process.env.OPENAI_CHAT_MODEL?.trim()
  return Boolean(model && model !== "fake-chat" && process.env.OPENAI_API_KEY)
}

export function getFormatModel() {
  return process.env.OPENAI_FORMAT_MODEL?.trim() || "gpt-5-nano"
}

/**
 * Imports need to preserve a document's layout, which is a materially harder
 * task than the short-format operations that use `OPENAI_FORMAT_MODEL`.
 * Prefer an import-specific override and otherwise use the configured chat
 * model so deployments can opt into a stronger formatter without changing
 * other features.
 */
export function getWikiImportModel() {
  return process.env.OPENAI_WIKI_IMPORT_MODEL?.trim() || getChatModel()
}

export function getTranscriptionModel() {
  return process.env.OPENAI_TRANSCRIPTION_MODEL?.trim() || "gpt-4o-transcribe"
}

export async function createEmbeddingsWithOpenAI(
  texts: string[],
  signal?: AbortSignal
) {
  if (!texts.length) {
    return []
  }

  const { model, dimensions } = getEmbeddingConfig()
  if (model === "fake-embedding") {
    return texts.map((text) => {
      const vector = Array<number>(dimensions).fill(0)
      for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
        let hash = 0
        for (const character of word)
          hash = (hash * 31 + character.charCodeAt(0)) >>> 0
        vector[hash % dimensions] += 1
      }
      return vector
    })
  }
  const client = getOpenAIClient()
  const response = await client.embeddings.create(
    {
      model,
      input: texts,
      dimensions,
    },
    signal ? { signal, maxRetries: 0, timeout: 3000 } : undefined
  )

  return response.data.map((item) => item.embedding)
}

export async function createChatResponseWithOpenAI(
  {
    model,
    input,
    instructions,
    prompt_cache_key,
  }: {
    model: string
    input: string
    instructions?: string
    prompt_cache_key?: string
  },
  options?: { timeoutMs?: number }
) {
  const client = getOpenAIClient()
  const body = {
    model,
    input,
    instructions,
    prompt_cache_key,
  }
  if (!options?.timeoutMs) return client.responses.create(body)
  return client.responses.create(body, {
    timeout: options.timeoutMs,
    maxRetries: 0,
  })
}

export async function createTranscriptionWithOpenAI(file: File) {
  const client = getOpenAIClient()
  const response = await client.audio.transcriptions.create({
    file,
    model: getTranscriptionModel(),
  })

  return typeof response.text === "string" ? response.text.trim() : ""
}

export async function createAgentResponseWithOpenAI(
  params: ResponseCreateParamsNonStreaming,
  options?: AgentResponseRequestOptions
) {
  const client = getOpenAIClient()
  return client.responses.create(params, options)
}

// Each Responses API step is streamed. Tool calls are handled by the caller.
export async function streamMiloResponse(
  params: ResponseCreateParamsNonStreaming,
  onToken: (token: string) => void,
  signal?: AbortSignal
): Promise<unknown> {
  if (params.model === "fake-chat") {
    const tokens = [
      "Please check ",
      "the linked wiki page ",
      "for the latest details.",
    ]
    let output = ""
    for (const token of tokens) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"))
          return
        }
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", abort)
          resolve()
        }, 500)
        function abort() {
          clearTimeout(timer)
          reject(new DOMException("Aborted", "AbortError"))
        }
        signal?.addEventListener("abort", abort, { once: true })
      })
      output += token
      onToken(token)
    }
    return { output_text: output, output: [] }
  }
  const client = getOpenAIClient()
  const stream = await client.responses.create(
    { ...params, stream: true },
    { signal, maxRetries: 0 }
  )
  let response: unknown
  let hasCall = false
  let outputText = ""
  for await (const event of stream) {
    if (
      event.type === "response.output_item.added" &&
      event.item.type === "function_call"
    )
      hasCall = true
    if (event.type === "response.output_text.delta") {
      outputText += event.delta
      if (!hasCall) onToken(event.delta)
    }
    if (event.type === "response.completed") response = event.response
    if (event.type === "response.failed" || event.type === "error")
      throw new Error("Milo could not complete the answer.")
  }
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError")
  if (!response) throw new Error("Milo's response ended unexpectedly.")
  return { ...(response as object), output_text: outputText }
}
