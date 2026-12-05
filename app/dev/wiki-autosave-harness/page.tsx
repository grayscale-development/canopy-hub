import { notFound } from "next/navigation"

export const dynamic = "force-dynamic"

export default async function WikiAutosaveHarnessPage({
  searchParams,
}: {
  searchParams: Promise<{ state?: string }>
}) {
  // Production builds replace NODE_ENV and never render the harness.
  // The route answers 404. Dev and test servers render it for screenshots.
  if (process.env.NODE_ENV === "production") notFound()
  const { WikiAutosaveHarness } = await import("./harness")
  const params = await searchParams
  return <WikiAutosaveHarness state={params.state ?? "saved"} />
}
