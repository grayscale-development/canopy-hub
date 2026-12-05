// Refreshes raw.employee_latest_context after a finished production_data sync.
// A failure is logged and recorded as a hub alert. It must not change the
// sync status or throw into the caller. An unchanged production load is still
// refreshed: the SQL replace is idempotent and keeps the cache aligned.

export interface EmployeeContextRefreshResult {
  error: { message: string } | null;
}

export async function refreshEmployeeLatestContextAfterSync(input: {
  sourceKey: string;
  status: string;
  terminal: boolean;
  refresh: () => Promise<EmployeeContextRefreshResult>;
  recordAlert: (message: string, durationMs: number) => Promise<void>;
  logError: (message: string, fields?: Record<string, unknown>) => void;
}): Promise<void> {
  if (!input.terminal || input.status !== "success" || input.sourceKey !== "production_data") {
    return;
  }

  const started = Date.now();
  try {
    const result = await input.refresh();
    if (!result.error) return;
    const message = result.error.message || "Employee context refresh failed.";
    input.logError("employee context refresh failed", {
      source: input.sourceKey,
      error: message,
    });
    await recordAlertSafely(input, message, Date.now() - started);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Employee context refresh failed.";
    input.logError("employee context refresh failed", {
      source: input.sourceKey,
      error: message,
    });
    await recordAlertSafely(input, message, Date.now() - started);
  }
}

async function recordAlertSafely(
  input: {
    recordAlert: (message: string, durationMs: number) => Promise<void>;
    logError: (message: string, fields?: Record<string, unknown>) => void;
  },
  message: string,
  durationMs: number,
): Promise<void> {
  try {
    await input.recordAlert(message, durationMs);
  } catch (err) {
    input.logError("hub alert insert failed", {
      error: err instanceof Error ? err.message : "hub alert insert failed",
    });
  }
}
