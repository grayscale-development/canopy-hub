export const CANOPY_PRODUCTION_SOURCE = "production_data";

export function shouldRefreshCanopyProduction(
  sourceKey: string,
  status: string,
): boolean {
  return sourceKey === CANOPY_PRODUCTION_SOURCE && status === "success";
}

export type CanopyRefreshRpc = () => Promise<{
  error: { message: string } | null;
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
    const { error } = await input.rpc();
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
