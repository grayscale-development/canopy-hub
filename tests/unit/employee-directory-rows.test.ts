import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
}))

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocks.createClient,
}))

import { fetchEmployeeDirectoryRows } from "@/lib/hub-data"

const SELECT_LIST =
  "user_id,user_name,user_email,default_role,context_division_id,context_division_name,context_branch_id,context_branch_name,employee_directory_payload_fields"

function directoryRow(id: string, extra: Record<string, unknown> = {}) {
  return {
    user_id: id,
    user_name: `Name ${id}`,
    user_email: `${id}@example.com`,
    default_role: "Processor",
    context_division_id: "D1",
    context_division_name: "North",
    context_branch_id: "B1",
    context_branch_name: "North Branch",
    employee_directory_payload_fields: { mobile_phone: "555-0100" },
    ...extra,
  }
}

function pagedClient(pages: unknown[][]) {
  const calls: Array<{ select: string; gt: string | null; limit: number }> = []
  let index = 0
  let pendingGt: string | null = null
  const request = {
    select: vi.fn(),
    order: vi.fn(),
    gt: vi.fn(),
    limit: vi.fn(async (limit: number) => {
      const select = request.select.mock.calls.at(-1)?.[0]
      calls.push({ select, gt: pendingGt, limit })
      pendingGt = null
      const page = pages[index] ?? []
      index += 1
      return { data: page, error: null }
    }),
  }
  request.select.mockReturnValue(request)
  request.order.mockReturnValue(request)
  request.gt.mockImplementation((_column: string, value: string) => {
    pendingGt = value
    return request
  })
  return {
    calls,
    request,
    client: {
      schema: vi.fn(() => ({
        from: vi.fn(() => request),
      })),
    },
  }
}

describe("fetchEmployeeDirectoryRows", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("pages by user_id with a keyset and does not select raw_payload", async () => {
    const first = Array.from({ length: 1000 }, (_, index) =>
      directoryRow(String(index).padStart(4, "0"))
    )
    const second = [
      directoryRow("1000", {
        user_name: "Ada Lovelace",
        default_role: "  ",
        employee_directory_payload_fields: {
          job_title: "Closer",
          mobile_phone: "555-0199",
          division_name: "Payload Division",
        },
      }),
    ]
    const paged = pagedClient([first, second])
    mocks.createClient.mockResolvedValue(paged.client)

    const rows = await fetchEmployeeDirectoryRows()

    expect(rows).toHaveLength(1001)
    expect(paged.calls.map((call) => call.select)).toEqual([
      SELECT_LIST,
      SELECT_LIST,
    ])
    expect(SELECT_LIST.includes("raw_payload")).toBe(false)
    expect(paged.request.order).toHaveBeenCalledWith("user_id", {
      ascending: true,
    })
    expect(paged.calls.map((call) => [call.gt, call.limit])).toEqual([
      [null, 1000],
      ["0999", 1000],
    ])
    const ada = rows.find((row) => row.id === "1000")
    expect(ada).toMatchObject({
      employee: "Ada Lovelace",
      jobTitle: "Closer",
      mobilePhone: "555-0199",
      division: "Payload Division",
      workEmail: "1000@example.com",
    })
  })

  it("stops after a short page", async () => {
    const paged = pagedClient([[directoryRow("1"), directoryRow("2")]])
    mocks.createClient.mockResolvedValue(paged.client)

    const rows = await fetchEmployeeDirectoryRows()

    expect(rows.map((row) => row.id)).toEqual(["1", "2"])
    expect(paged.calls).toEqual([
      { select: SELECT_LIST, gt: null, limit: 1000 },
    ])
  })

  it("stops when a full page does not advance the user_id cursor", async () => {
    const stuck = Array.from({ length: 1000 }, () =>
      directoryRow("x", { user_id: "" })
    )
    const paged = pagedClient([stuck, [directoryRow("should-not-load")]])
    mocks.createClient.mockResolvedValue(paged.client)

    const rows = await fetchEmployeeDirectoryRows()

    expect(rows).toHaveLength(1000)
    expect(paged.calls).toHaveLength(1)
  })

  it("throws the PostgREST error", async () => {
    const request = {
      select: vi.fn(),
      order: vi.fn(),
      gt: vi.fn(),
      limit: vi.fn(async () => ({
        data: null,
        error: { message: "canceling statement due to statement timeout" },
      })),
    }
    request.select.mockReturnValue(request)
    request.order.mockReturnValue(request)
    request.gt.mockReturnValue(request)
    mocks.createClient.mockResolvedValue({
      schema: () => ({ from: () => request }),
    })

    await expect(fetchEmployeeDirectoryRows()).rejects.toThrow(
      /statement timeout/
    )
  })
})
