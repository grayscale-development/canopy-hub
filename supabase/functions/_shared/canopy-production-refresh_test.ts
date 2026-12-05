import {
  refreshCanopyProductionMonthly,
  shouldRefreshCanopyProduction,
  syncRefreshTasks,
} from "./canopy-production-refresh.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

Deno.test("canopy refresh runs only after a successful production_data sync", () => {
  assertEquals(shouldRefreshCanopyProduction("production_data", "success"), true);
  assertEquals(shouldRefreshCanopyProduction("production_data", "failed"), false);
  assertEquals(shouldRefreshCanopyProduction("production_data", "partial"), false);
  assertEquals(shouldRefreshCanopyProduction("production_data", "running"), false);
  assertEquals(
    shouldRefreshCanopyProduction("processing_events", "success"),
    false,
  );
  assertEquals(
    shouldRefreshCanopyProduction("underwriting_events", "success"),
    false,
  );
});

Deno.test("canopy refresh calls the rpc and resolves when it succeeds", async () => {
  const calls: string[] = [];
  await refreshCanopyProductionMonthly({
    runId: "run-1",
    rpc: async () => {
      calls.push("rpc");
      return { error: null };
    },
    recordAlert: async () => {
      calls.push("alert");
    },
    log: () => {
      calls.push("log");
    },
  });
  assertEquals(calls, ["rpc"]);
});

Deno.test("canopy refresh logs and alerts when the rpc returns an error", async () => {
  const alerts: string[] = [];
  const logs: string[] = [];
  await refreshCanopyProductionMonthly({
    runId: "run-2",
    rpc: async () => ({ error: { message: "duplicate key", code: "23505" } }),
    recordAlert: async (message) => {
      alerts.push(message);
    },
    log: (_level, message) => {
      logs.push(message);
    },
    sleep: async () => {
      throw new Error("should not sleep");
    },
  });
  assertEquals(alerts, ["duplicate key"]);
  assertEquals(logs, ["canopy production monthly refresh failed"]);
});

Deno.test("canopy refresh is non-fatal when the rpc throws", async () => {
  const alerts: string[] = [];
  await refreshCanopyProductionMonthly({
    runId: "run-3",
    rpc: async () => {
      throw new Error("connection reset");
    },
    recordAlert: async (message) => {
      alerts.push(message);
    },
    log: () => {},
  });
  assertEquals(alerts, ["connection reset"]);
});

Deno.test("canopy refresh is non-fatal when the alert insert throws", async () => {
  let loggedAlertFailure = false;
  await refreshCanopyProductionMonthly({
    runId: "run-4",
    rpc: async () => {
      throw new Error("refresh failed");
    },
    recordAlert: async () => {
      throw new Error("alert insert failed");
    },
    log: (_level, message) => {
      if (message === "canopy production monthly refresh alert failed") {
        loggedAlertFailure = true;
      }
    },
  });
  if (!loggedAlertFailure) {
    throw new Error("expected the alert failure to be logged");
  }
});

const dashboardSources = new Set([
  "production_data",
  "processing_events",
  "underwriting_events",
]);

Deno.test("canopy refresh is gated on its own, not on the dashboard snapshot set", () => {
  assertEquals(
    syncRefreshTasks({
      sourceKey: "production_data",
      status: "success",
      shouldContinue: false,
      dashboardSnapshotSources: new Set([
        "processing_events",
        "underwriting_events",
      ]),
    }),
    ["canopy_production"],
  );
  assertEquals(
    syncRefreshTasks({
      sourceKey: "production_data",
      status: "success",
      shouldContinue: false,
      dashboardSnapshotSources: dashboardSources,
    }),
    ["department_snapshots", "canopy_production"],
  );
  assertEquals(
    syncRefreshTasks({
      sourceKey: "processing_events",
      status: "success",
      shouldContinue: false,
      dashboardSnapshotSources: dashboardSources,
    }),
    ["department_snapshots"],
  );
  assertEquals(
    syncRefreshTasks({
      sourceKey: "underwriting_events",
      status: "success",
      shouldContinue: false,
      dashboardSnapshotSources: dashboardSources,
    }),
    ["department_snapshots"],
  );
  for (const status of ["failed", "partial", "running"]) {
    assertEquals(
      syncRefreshTasks({
        sourceKey: "production_data",
        status,
        shouldContinue: false,
        dashboardSnapshotSources: dashboardSources,
      }),
      [],
    );
  }
  assertEquals(
    syncRefreshTasks({
      sourceKey: "production_data",
      status: "success",
      shouldContinue: true,
      dashboardSnapshotSources: dashboardSources,
    }),
    [],
  );
});

Deno.test("canopy refresh retries a statement timeout once and skips the alert when the retry works", async () => {
  const calls: string[] = [];
  const alerts: string[] = [];
  const sleeps: number[] = [];
  await refreshCanopyProductionMonthly({
    runId: "run-timeout-ok",
    rpc: async () => {
      calls.push("rpc");
      if (calls.length === 1) {
        return {
          error: {
            message: "canceling statement due to statement timeout",
            code: "57014",
          },
        };
      }
      return { error: null };
    },
    recordAlert: async (message) => {
      alerts.push(message);
    },
    log: () => {
      calls.push("log");
    },
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  assertEquals(calls, ["rpc", "rpc"]);
  assertEquals(alerts, []);
  assertEquals(sleeps, [2000]);
});

Deno.test("canopy refresh logs and alerts when the timeout retry also fails", async () => {
  let rpcCalls = 0;
  const alerts: string[] = [];
  const logs: string[] = [];
  await refreshCanopyProductionMonthly({
    runId: "run-timeout-fail",
    rpc: async () => {
      rpcCalls += 1;
      return {
        error: {
          message: "canceling statement due to statement timeout",
          code: "57014",
        },
      };
    },
    recordAlert: async (message) => {
      alerts.push(message);
    },
    log: (_level, message) => {
      logs.push(message);
    },
    sleep: async () => {},
  });
  assertEquals(rpcCalls, 2);
  assertEquals(alerts, ["canceling statement due to statement timeout"]);
  assertEquals(logs, ["canopy production monthly refresh failed"]);
});

Deno.test("canopy refresh does not retry a non-timeout rpc error", async () => {
  let rpcCalls = 0;
  const alerts: string[] = [];
  await refreshCanopyProductionMonthly({
    runId: "run-nontimeout",
    rpc: async () => {
      rpcCalls += 1;
      return { error: { message: "refresh failed", code: "P0001" } };
    },
    recordAlert: async (message) => {
      alerts.push(message);
    },
    log: () => {},
    sleep: async () => {
      throw new Error("should not sleep");
    },
  });
  assertEquals(rpcCalls, 1);
  assertEquals(alerts, ["refresh failed"]);
});
