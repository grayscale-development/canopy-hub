export type LogFn = (
  level: "info" | "warn" | "error",
  message: string,
  context?: Record<string, unknown>,
) => void;

export type PostNextFn = (
  sourceConfigId: string,
  queue: string[],
) => Promise<void>;

export type TerminalRunStatus = "success" | "partial" | "failed";

export function isTerminalRunStatus(status: string): status is TerminalRunStatus {
  return status === "success" || status === "partial" || status === "failed";
}

export interface HandoffInput {
  status: string;
  queue: string[];
  runId: string;
  fromSourceKey: string;
  reason: "success" | "partial" | "continue_run_failed" | "outer_catch";
}

export function createQueueHandoff(deps: { postNext: PostNextFn; log: LogFn }) {
  let handedOff = false;

  const handoffIfTerminal = async (input: HandoffInput): Promise<void> => {
    if (handedOff) return;
    if (!isTerminalRunStatus(input.status)) return;
    if (!input.queue.length) return;
    handedOff = true;

    const [nextSourceConfigId, ...rest] = input.queue;
    try {
      await deps.postNext(nextSourceConfigId, rest);
      deps.log("info", "data-sync queued next source", {
        runId: input.runId,
        fromSourceKey: input.fromSourceKey,
        nextSourceConfigId,
        remainingQueueLength: rest.length,
        reason: input.reason,
        status: input.status,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      deps.log("error", "data-sync queue hand-off failed", {
        runId: input.runId,
        fromSourceKey: input.fromSourceKey,
        nextSourceConfigId,
        remainingQueueLength: rest.length,
        reason: input.reason,
        error: message,
      });
    }
  };

  return {
    handoffIfTerminal,
    get didHandoff() {
      return handedOff;
    },
  };
}
