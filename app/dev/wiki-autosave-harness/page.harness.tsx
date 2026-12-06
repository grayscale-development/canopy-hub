import { notFound } from "next/navigation"

export const dynamic = "force-dynamic"

export default async function WikiAutosaveHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>
}) {
  // Next includes this file only when WIKI_AUTOSAVE_SCREENSHOTS=1, because
  // its extension is `harness.tsx`. A normal production build has no route.
  // This check is a second gate if that env var was set for a production build.
  if (process.env.NODE_ENV === "production") notFound()
  const { WikiAutosaveHarness } = await import("./harness")
  const params = await searchParams
  return <WikiAutosaveHarness state={params.state ?? "saved"} />
}
