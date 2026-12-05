"use server"

import { revalidatePath } from "next/cache"

import { userHasPermissionCode } from "@/lib/permissions"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import { WIKI_MANAGE_PERMISSION } from "@/lib/wiki"
import {
  wikiAutosaveFailure,
  type WikiAutosaveResult,
} from "@/lib/wiki-autosave"
import {
  performWikiAutosave,
  type WikiAutosaveInput,
} from "@/lib/wiki-autosave-server"

async function authorizedWikiEditor() {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { supabase, allowed: false }
  const allowed = await userHasPermissionCode({
    supabase,
    userId: user.id,
    code: WIKI_MANAGE_PERMISSION,
  })
  return { supabase, allowed }
}

export async function autosaveWikiPageAction(
  input: WikiAutosaveInput
): Promise<WikiAutosaveResult> {
  try {
    const { supabase, allowed } = await authorizedWikiEditor()
    if (!allowed) return wikiAutosaveFailure("forbidden")
    return performWikiAutosave({
      canManage: true,
      input,
      rpc: async (args) => {
        const { data, error } = await supabase.rpc("autosave_wiki_page", args)
        return { data, error }
      },
      revalidate: () => revalidatePath("/wiki", "layout"),
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : ""
    if (message.toLowerCase().includes("permission")) {
      return wikiAutosaveFailure("forbidden")
    }
    return wikiAutosaveFailure("unavailable")
  }
}
