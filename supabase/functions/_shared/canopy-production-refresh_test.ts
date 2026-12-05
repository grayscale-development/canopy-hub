import {
  refreshCanopyProductionMonthly,
  shouldRefreshCanopyProduction,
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
    rpc: async () => ({ error: { message: "statement timeout" } }),
    recordAlert: async (message) => {
      alerts.push(message);
    },
    log: (_level, message) => {
      logs.push(message);
    },
  });
  assertEquals(alerts, ["statement timeout"]);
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

Deno.test("data-sync success path calls the canopy refresh helper", async () => {
  const source = await Deno.readTextFile(
    new URL("../data-sync/index.ts", import.meta.url),
  );
  const success = source.indexOf('} else if (status === "success") {');
  const nextGate = source.indexOf("if (!shouldContinue)", success);
  if (success < 0 || nextGate < 0) {
    throw new Error("success branch not found in data-sync");
  }
  const branch = source.slice(success, nextGate);
  if (!branch.includes("shouldRefreshCanopyProduction(source.source_key, status)")) {
    throw new Error("success branch does not call shouldRefreshCanopyProduction");
  }
  if (!branch.includes("refreshCanopyProductionMonthly(")) {
    throw new Error("success branch does not call refreshCanopyProductionMonthly");
  }
  if (!branch.includes("refreshDepartmentSnapshots(source.source_key, runId)")) {
    throw new Error("department snapshot refresh was removed from the success branch");
  }
  if (!branch.includes('rpc("refresh_canopy_production_monthly")')) {
    throw new Error("success branch does not call refresh_canopy_production_monthly");
  }
});
