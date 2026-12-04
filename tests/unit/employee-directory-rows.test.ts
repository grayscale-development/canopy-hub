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
  const calls: Array<{ select: string; from: number; to: number }> = []
  let index = 0
  const request = {
    select: vi.fn(),
    order: vi.fn(),
    range: vi.fn(async (from: number, to: number) => {
      const select = request.select.mock.calls.at(-1)?.[0]
      calls.push({ select, from, to })
      const page = pages[index] ?? []
      index += 1
      return { data: page, error: null }
    }),
  }
  request.select.mockReturnValue(request)
  request.order.mockReturnValue(request)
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

  it("pages by user_id and does not select raw_payload", async () => {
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
    expect(paged.calls.map((call) => [call.from, call.to])).toEqual([
      [0, 999],
      [1000, 1999],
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
    expect(paged.calls).toHaveLength(1)
  })

  it("throws the PostgREST error", async () => {
    const request = {
      select: vi.fn(),
      order: vi.fn(),
      range: vi.fn(async () => ({
        data: null,
        error: { message: "canceling statement due to statement timeout" },
      })),
    }
    request.select.mockReturnValue(request)
    request.order.mockReturnValue(request)
    mocks.createClient.mockResolvedValue({
      schema: () => ({ from: () => request }),
    })

    await expect(fetchEmployeeDirectoryRows()).rejects.toThrow(
      /statement timeout/
    )
  })
})
