const serverOnly = new URL("./server-only.mjs", import.meta.url).href

export function resolve(specifier, context, nextResolve) {
  if (specifier === "server-only") {
    return { shortCircuit: true, url: serverOnly }
  }
  return nextResolve(specifier, context)
}
