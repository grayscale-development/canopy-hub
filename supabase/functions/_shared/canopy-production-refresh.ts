import {
  isStatementTimeout,
  retryOnceOnTimeout,
} from "./sync-retry.ts";

export const CANOPY_PRODUCTION_SOURCE = "production_data";

export type SyncRefreshTask = "department_snapshots" | "canopy_production";

export function shouldRefreshCanopyProduction(
  sourceKey: string,
  status: string,
): boolean {
  return sourceKey === CANOPY_PRODUCTION_SOURCE && status === "success";
}

// Department snapshots and canopy totals are chosen separately. Removing
// production_data from the dashboard set must not stop the home chart refresh.
export function syncRefreshTasks(input: {
  sourceKey: string;
  status: string;
  shouldContinue: boolean;
  dashboardSnapshotSources: ReadonlySet<string>;
}): SyncRefreshTask[] {
  if (input.shouldContinue || input.status !== "success") return [];
  const tasks: SyncRefreshTask[] = [];
  if (input.dashboardSnapshotSources.has(input.sourceKey)) {
    tasks.push("department_snapshots");
  }
  if (shouldRefreshCanopyProduction(input.sourceKey, input.status)) {
    tasks.push("canopy_production");
  }
  return tasks;
}

// message and code are the original PostgREST error. Collapsing to message
// hides SQLSTATE 57014 from isStatementTimeout.
export type CanopyRefreshRpcError = {
  message: string;
  code?: string | null;
};

export type CanopyRefreshRpc = () => Promise<{
  error: CanopyRefreshRpcError | null;
}>;

export async function refreshCanopyProductionMonthly(input: {
  runId: string;
  rpc: CanopyRefreshRpc;
  recordAlert: (message: string) => Promise<void>;
  log: (
    level: "error",
    message: string,
    context?: Record<string, unknown>,
  ) => void;
  sleep?: (ms: number) => Promise<void>;
}): Promise<void> {
  const alert = async (message: string): Promise<void> => {
    try {
      await input.recordAlert(message);
    } catch (alertErr) {
      const alertMessage = alertErr instanceof Error
        ? alertErr.message
        : String(alertErr);
      input.log("error", "canopy production monthly refresh alert failed", {
        runId: input.runId,
        error: alertMessage,
      });
    }
  };

  try {
    const { error } = await retryOnceOnTimeout(
      input.rpc,
      (result) => Boolean(result.error && isStatementTimeout(result.error)),
      input.sleep ? { sleep: input.sleep } : {},
    );
    if (!error) return;
    input.log("error", "canopy production monthly refresh failed", {
      runId: input.runId,
      error: error.message,
    });
    await alert(error.message);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    input.log("error", "canopy production monthly refresh failed", {
      runId: input.runId,
      error: message,
    });
    await alert(message);
  }
}
