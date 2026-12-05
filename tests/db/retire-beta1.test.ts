import { randomUUID } from "node:crypto"

import { createClient } from "@supabase/supabase-js"
import { describe, expect, it } from "vitest"

const dbDescribe =
  process.env.CANOPY_DB_TESTS === "1" ? describe : describe.skip

function localClient(key: string) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
  if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url)) {
    throw new Error("Local Supabase required")
  }
  return createClient(url, key, { auth: { persistSession: false } })
}

async function signIn(email: string) {
  const client = localClient(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "")
  const { error } = await client.auth.signInWithPassword({
    email,
    password: process.env.CANOPY_TEST_PASSWORD ?? "canopy-test-password",
  })
  expect(error).toBeNull()
  return client
}

dbDescribe("retired beta.1 permission", () => {
  it("drops the permission and keeps published wiki reads for a user with no permissions", async () => {
    const admin = localClient(process.env.SUPABASE_SERVICE_ROLE_KEY ?? "")
    const viewer = await signIn("standard@canopy.test")
    const manager = await signIn("wiki-manager@canopy.test")
    const anon = localClient(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "")
    const run = randomUUID()
    const root = randomUUID()
    const published = randomUUID()
    const draft = randomUUID()
    const archived = randomUUID()
    const asset = randomUUID()

    const { data: betaRows, error: betaError } = await viewer
      .from("permissions")
      .select("code")
      .eq("code", "beta.1")
    expect(betaError).toBeNull()
    expect(betaRows).toEqual([])

    const inserted = await admin.from("wiki_nodes").insert([
      {
        id: root,
        type: "folder",
        slug: `retire-${run}`,
        title: "Retire",
        status: "published",
      },
    ])
    expect(inserted.error).toBeNull()
    const pages = await admin.from("wiki_nodes").insert([
      {
        id: published,
        parent_id: root,
        type: "page",
        slug: "published",
        title: "Published page",
        status: "published",
      },
      {
        id: draft,
        parent_id: root,
        type: "page",
        slug: "draft",
        title: "Draft page",
        status: "draft",
      },
      {
        id: archived,
        parent_id: root,
        type: "page",
        slug: "archived",
        title: "Archived page",
        status: "archived",
      },
    ])
    expect(pages.error).toBeNull()
    const revision = await admin
      .from("wiki_page_revisions")
      .insert({
        node_id: published,
        blocks: [],
        plain_text: "Published words",
      })
      .select("id")
      .single()
    expect(revision.error).toBeNull()
    const current = await admin
      .from("wiki_nodes")
      .update({ current_revision_id: revision.data!.id })
      .eq("id", published)
    expect(current.error).toBeNull()
    const assetRow = await admin
      .from("wiki_assets")
      .insert({
        id: asset,
        node_id: published,
        storage_bucket: "Wiki",
        storage_path: `${published}/${asset}/note.txt`,
        file_name: "note.txt",
        mime_type: "text/plain",
        size_bytes: 10,
        kind: "document",
        status: "active",
      })
      .select("id")
      .single()
    expect(assetRow.error).toBeNull()

    try {
      const visible = await viewer
        .from("wiki_nodes")
        .select("id")
        .in("id", [published, draft, archived])
      expect(visible.error).toBeNull()
      expect(visible.data?.map((row) => row.id)).toEqual([published])

      const revisions = await viewer
        .from("wiki_page_revisions")
        .select("id")
        .eq("node_id", published)
      expect(revisions.error).toBeNull()
      expect(revisions.data?.map((row) => row.id)).toEqual([revision.data!.id])

      const draftRevisions = await viewer
        .from("wiki_page_revisions")
        .select("id")
        .eq("node_id", draft)
      expect(draftRevisions.error).toBeNull()
      expect(draftRevisions.data).toEqual([])

      const assets = await viewer
        .from("wiki_assets")
        .select("id")
        .eq("id", asset)
      expect(assets.error).toBeNull()
      expect(assets.data?.map((row) => row.id)).toEqual([asset])

      for (const [id, allowed] of [
        [published, true],
        [draft, false],
        [archived, false],
      ] as const) {
        const access = await viewer.rpc("milo_can_access_wiki_node", {
          target_id: id,
        })
        expect(access.error).toBeNull()
        expect(access.data).toBe(allowed)
        const source = await viewer.rpc("milo_can_access_knowledge_source", {
          source_type: "wiki_page",
          source_id: id,
          source_url: `/wiki/${id}`,
          source_metadata: {},
        })
        expect(source.error).toBeNull()
        expect(source.data).toBe(allowed)
      }

      const managerDraft = await manager.rpc("milo_can_access_wiki_node", {
        target_id: draft,
      })
      expect(managerDraft.error).toBeNull()
      expect(managerDraft.data).toBe(true)

      const anonNodes = await anon.from("wiki_nodes").select("id").eq("id", published)
      expect(anonNodes.data ?? []).toEqual([])
      const anonAccess = await anon.rpc("milo_can_access_wiki_node", {
        target_id: published,
      })
      expect(anonAccess.data === true).toBe(false)

      const edit = await viewer.rpc("apply_milo_edit", {
        p_thread_id: randomUUID(),
        p_message_id: randomUUID(),
        p_card_id: "card",
        p_action: "approve",
        p_page_url: "/wiki/1",
      })
      expect(edit.error?.message ?? "").toMatch(/forbidden/i)
      const alert = await viewer.rpc("apply_identical_wiki_alert", {
        p_alert_id: randomUUID(),
      })
      expect(alert.error?.message ?? "").toMatch(/forbidden/i)
      const restored = await viewer.rpc("restore_archived_wiki_folder", {
        target_id: root,
      })
      expect(restored.error).not.toBeNull()
    } finally {
      await admin.from("wiki_nodes").delete().in("id", [published, draft, archived, root])
    }
  })
})
