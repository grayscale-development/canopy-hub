import { refreshEmployeeLatestContextAfterSync } from "./employee-context-refresh.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

Deno.test("a successful production sync refreshes context even with no row delta", async () => {
  let calls = 0;
  await refreshEmployeeLatestContextAfterSync({
    sourceKey: "production_data",
    status: "success",
    terminal: true,
    refresh: async () => {
      calls += 1;
      return { error: null };
    },
    recordAlert: async () => {
      throw new Error("alert should not run");
    },
    logError: () => {
      throw new Error("log should not run");
    },
  });
  assertEquals(calls, 1);
});

Deno.test("other sources, failed runs, and non-terminal chunks do not refresh", async () => {
  const calls: string[] = [];
  const refresh = async () => {
    calls.push("refresh");
    return { error: null };
  };
  await refreshEmployeeLatestContextAfterSync({
    sourceKey: "branches",
    status: "success",
    terminal: true,
    refresh,
    recordAlert: async () => {},
    logError: () => {},
  });
  await refreshEmployeeLatestContextAfterSync({
    sourceKey: "production_data",
    status: "failed",
    terminal: true,
    refresh,
    recordAlert: async () => {},
    logError: () => {},
  });
  await refreshEmployeeLatestContextAfterSync({
    sourceKey: "production_data",
    status: "success",
    terminal: false,
    refresh,
    recordAlert: async () => {},
    logError: () => {},
  });
  assertEquals(calls, []);
});

Deno.test("an RPC error is logged and alerted and does not throw", async () => {
  const alerts: string[] = [];
  const logs: string[] = [];
  await refreshEmployeeLatestContextAfterSync({
    sourceKey: "production_data",
    status: "success",
    terminal: true,
    refresh: async () => ({
      error: { message: "canceling statement due to statement timeout" },
    }),
    recordAlert: async (message) => {
      alerts.push(message);
    },
    logError: (message) => {
      logs.push(message);
    },
  });
  assertEquals(alerts, ["canceling statement due to statement timeout"]);
  assertEquals(logs, ["employee context refresh failed"]);
});

Deno.test("a thrown refresh is logged and alerted and does not throw", async () => {
  const alerts: string[] = [];
  await refreshEmployeeLatestContextAfterSync({
    sourceKey: "production_data",
    status: "success",
    terminal: true,
    refresh: async () => {
      throw new Error("socket hang up");
    },
    recordAlert: async (message) => {
      alerts.push(message);
    },
    logError: () => {},
  });
  assertEquals(alerts, ["socket hang up"]);
});

Deno.test("an alert insert failure is logged and does not throw", async () => {
  const logs: string[] = [];
  await refreshEmployeeLatestContextAfterSync({
    sourceKey: "production_data",
    status: "success",
    terminal: true,
    refresh: async () => {
      throw new Error("refresh down");
    },
    recordAlert: async () => {
      throw new Error("alert down");
    },
    logError: (message) => {
      logs.push(message);
    },
  });
  assert(logs.includes("employee context refresh failed"), logs.join(","));
  assert(logs.includes("hub alert insert failed"), logs.join(","));
});
