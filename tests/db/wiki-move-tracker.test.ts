import fs from "node:fs"
import path from "node:path"

import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { describe, expect, it } from "vitest"

const TEST_PASSWORD = process.env.CANOPY_TEST_PASSWORD ?? "canopy-test-password"
const shouldRunDbTests = process.env.CANOPY_DB_TESTS === "1"
const DRIVE = "https://drive.google.com/file/d/wiki-move-tracker-test/view"

function loadEnvFile(filePath: string) {
  if (!fs.existsSync(filePath)) return
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim())
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^"|"$/g, "")
    }
  }
}

function loadTestEnv() {
  loadEnvFile(path.resolve(process.cwd(), ".env.test.local"))
  loadEnvFile(path.resolve(process.cwd(), ".env.local"))
}

function localClient(key: string) {
  loadTestEnv()
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  if (!url || !key) throw new Error("Missing local Supabase env for DB tests.")
  if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url)) {
    throw new Error(`Refusing non-local Supabase URL: ${url}`)
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}

async function signIn(email: string) {
  loadTestEnv()
  const supabase = localClient(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
  const { error } = await supabase.auth.signInWithPassword({
    email,
    password: TEST_PASSWORD,
  })
  if (error) throw error
  return supabase
}

async function createWikiManager(admin: SupabaseClient) {
  const email = `wiki-move-${crypto.randomUUID()}@canopy.test`
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password: TEST_PASSWORD,
    email_confirm: true,
  })
  if (error || !data.user) throw error ?? new Error("Unable to create manager")
  const permissions = await admin
    .from("permissions")
    .select("id")
    .in("code", ["beta.1", "wiki.manage"])
  if (permissions.error || permissions.data.length !== 2) {
    throw permissions.error ?? new Error("Missing permissions")
  }
  const granted = await admin.from("user_permissions").insert(
    permissions.data.map((permission) => ({
      user_id: data.user.id,
      permission_id: permission.id,
    }))
  )
  if (granted.error) throw granted.error
  return { email, id: data.user.id, client: await signIn(email) }
}

async function department(
  admin: SupabaseClient,
  title: string
): Promise<string> {
  const existing = await admin
    .from("support_directory_sections")
    .select("id")
    .eq("kind", "department")
    .eq("title", title)
    .maybeSingle()
  if (existing.data?.id) return existing.data.id as string
  const inserted = await admin
    .from("support_directory_sections")
    .insert({ kind: "department", title, sort_order: 90 })
    .select("id")
    .single()
  if (inserted.error || !inserted.data) {
    throw inserted.error ?? new Error(`Unable to create ${title}`)
  }
  return inserted.data.id as string
}

async function insertItem(
  admin: SupabaseClient,
  args: {
    departmentId: string
    title?: string
    sourceKey?: string
  }
) {
  const sourceKey = args.sourceKey ?? `test-${crypto.randomUUID()}`
  const inserted = await admin
    .from("wiki_move_items")
    .insert({
      source_key: sourceKey,
      source: "training_wiki",
      title: args.title ?? "Disaster Recovery plan",
      url: `https://drive.google.com/file/d/${sourceKey}/view`,
      item_type: "gdrive_file",
      department_id: args.departmentId,
      department_title_snapshot: "Originating",
      seed_department_id: args.departmentId,
      department_source: "seed",
    })
    .select("id,version")
    .single()
  if (inserted.error || !inserted.data) {
    throw inserted.error ?? new Error("Unable to insert item")
  }
  return inserted.data as { id: string; version: number }
}

const dbDescribe = shouldRunDbTests ? describe : describe.skip

dbDescribe("wiki move tracker", { timeout: 30_000 }, () => {
  it("enforces RLS, version checks, undo ownership, done reassign, and allowlist", async () => {
    loadTestEnv()
    const admin = localClient(process.env.SUPABASE_SERVICE_ROLE_KEY!)
    const standard = await signIn("standard@canopy.test")
    const manager = await signIn("wiki-manager@canopy.test")
    const other = await createWikiManager(admin)
    const originating = await department(admin, "Originating")
    const operations = await department(admin, "Operations")
    const item = await insertItem(admin, { departmentId: originating })

    expect(
      (await standard.from("wiki_move_items").select("id").eq("id", item.id))
        .data
    ).toEqual([])
    expect(
      (
        await standard
          .from("wiki_move_events")
          .select("id")
          .eq("item_id", item.id)
      ).data
    ).toEqual([])
    expect(
      (
        await standard.from("wiki_move_items").insert({
          source_key: `denied-${crypto.randomUUID()}`,
          source: "training_wiki",
          title: "Nope",
          url: DRIVE,
          item_type: "gdrive_file",
        })
      ).error
    ).not.toBeNull()
    expect(
      (
        await standard.rpc("wiki_move_decide", {
          p_item_id: item.id,
          p_expected_version: 1,
          p_action: "moved",
        })
      ).error?.message
    ).toMatch(/forbidden/)

    const visible = await manager
      .from("wiki_move_items")
      .select("id")
      .eq("id", item.id)
    expect(visible.error).toBeNull()
    expect(visible.data).toEqual([{ id: item.id }])

    const stale = await manager.rpc("wiki_move_decide", {
      p_item_id: item.id,
      p_expected_version: 99,
      p_action: "moved",
    })
    expect(stale.error?.message).toMatch(/This changed since; use Change/)
    expect(
      (
        await admin
          .from("wiki_move_events")
          .select("id", { count: "exact", head: true })
          .eq("item_id", item.id)
      ).count
    ).toBe(0)

    const staleReassign = await manager.rpc("wiki_move_reassign", {
      p_item_id: item.id,
      p_expected_version: 99,
      p_to_department_id: operations,
    })
    expect(staleReassign.error?.message).toMatch(
      /This changed since; use Change/
    )

    const reassigned = await manager.rpc("wiki_move_reassign", {
      p_item_id: item.id,
      p_expected_version: 1,
      p_to_department_id: operations,
    })
    expect(reassigned.error).toBeNull()
    expect(reassigned.data).toBe(2)

    const reassignEvent = await manager
      .from("wiki_move_events")
      .select("id")
      .eq("item_id", item.id)
      .eq("action", "reassigned")
      .single()
    expect(reassignEvent.error).toBeNull()

    const otherUndo = await other.client.rpc("wiki_move_undo", {
      p_item_id: item.id,
      p_event_id: reassignEvent.data!.id,
      p_expected_version: 2,
    })
    expect(otherUndo.error?.message).toMatch(
      /You can only undo your own action/
    )

    const moved = await manager.rpc("wiki_move_decide", {
      p_item_id: item.id,
      p_expected_version: 2,
      p_action: "moved",
    })
    expect(moved.error).toBeNull()

    const undoAfterChange = await manager.rpc("wiki_move_undo", {
      p_item_id: item.id,
      p_event_id: reassignEvent.data!.id,
      p_expected_version: 3,
    })
    expect(undoAfterChange.error?.message).toMatch(
      /This changed since; use Change/
    )

    const doneReassign = await manager.rpc("wiki_move_reassign", {
      p_item_id: item.id,
      p_expected_version: 3,
      p_to_department_id: originating,
    })
    expect(doneReassign.error?.message).toMatch(
      /Only To do items can be sent to another team/
    )

    expect(
      (
        await admin.from("wiki_move_items").insert({
          source_key: `bad-${crypto.randomUUID()}`,
          source: "training_wiki",
          title: "Bad link",
          url: "javascript:alert(1)",
          item_type: "gdrive_file",
        })
      ).error?.message
    ).toMatch(/wiki_move_items_url_check|check/i)
    expect(
      (
        await admin.from("wiki_move_items").insert({
          source_key: `evil-${crypto.randomUUID()}`,
          source: "training_wiki",
          title: "Evil",
          url: "https://evil.example.com/file",
          item_type: "gdrive_file",
        })
      ).error?.message
    ).toMatch(/wiki_move_items_url_check|check/i)

    const latest = await manager
      .from("wiki_move_events")
      .select("id")
      .eq("item_id", item.id)
      .eq("action", "moved")
      .single()
    const undone = await manager.rpc("wiki_move_undo", {
      p_item_id: item.id,
      p_event_id: latest.data!.id,
      p_expected_version: 3,
    })
    expect(undone.error).toBeNull()
    expect(undone.data).toBe(4)
  })
})
