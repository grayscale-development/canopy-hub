import type { Metadata } from "next"
import { notFound, redirect } from "next/navigation"

import { WikiMoveScreen } from "@/components/wiki/wiki-move-screen"
import { BETA_1_PERMISSION } from "@/lib/permission-codes"
import { userHasPermissionCode } from "@/lib/permissions"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import { WIKI_MANAGE_PERMISSION } from "@/lib/wiki"

export const metadata: Metadata = { title: "Wiki move" }

function displayName(user: {
  email?: string | null
  identities?: Array<{ provider?: string; identity_data?: unknown }> | null
  user_metadata?: unknown
}) {
  const googleIdentity = user.identities?.find(
    (identity) => identity.provider === "google"
  )
  const identityData = (googleIdentity?.identity_data ?? {}) as Record<
    string,
    unknown
  >
  const metadata = (user.user_metadata ?? {}) as Record<string, unknown>
  return (
    (metadata.full_name as string | undefined) ??
    (metadata.name as string | undefined) ??
    (identityData.full_name as string | undefined) ??
    (identityData.name as string | undefined) ??
    user.email?.split("@")[0] ??
    "Unknown"
  )
}

function WikiSetupRequired() {
  return (
    <div
      data-milo-clearance
      className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
    >
      <div className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-4 p-4 md:p-6">
        <div className="rounded-lg border bg-card p-6">
          <h1 className="text-2xl font-semibold">Wiki Setup Required</h1>
          <p className="mt-3 text-sm leading-6 text-muted-foreground">
            The Wiki database tables are not available in Supabase yet. Apply
            the latest migration, then refresh this page. If the migration was
            just applied, restart the local Supabase services or reload the API
            schema cache.
          </p>
          <p className="mt-4 rounded-lg bg-muted p-3 text-sm">
            Migration file:{" "}
            <code>supabase/migrations/202607280008_wiki_rag_chat.sql</code>
          </p>
        </div>
      </div>
    </div>
  )
}

export default async function WikiMovePage({
  searchParams,
}: {
  searchParams: Promise<{
    dept?: string
    source?: string
    status?: string
    q?: string
  }>
}) {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  const query = await searchParams
  const screenPromise = WikiMoveScreen({
    userId: user.id,
    userName: displayName(user),
    query,
  })
  const [canAccessBeta1, canManageWiki] = await Promise.all([
    userHasPermissionCode({
      supabase,
      userId: user.id,
      code: BETA_1_PERMISSION,
    }),
    userHasPermissionCode({
      supabase,
      userId: user.id,
      code: WIKI_MANAGE_PERMISSION,
    }),
  ])
  if (!canAccessBeta1) redirect("/home")
  if (!canManageWiki) {
    void screenPromise.catch(() => undefined)
    notFound()
  }

  const screen = await screenPromise
  if (screen.missingSchema) return <WikiSetupRequired />

  return (
    <div
      data-milo-clearance
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain bg-white dark:bg-[#1F1F1F]"
    >
      {screen.node}
    </div>
  )
}
