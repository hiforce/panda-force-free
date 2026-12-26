import { TurnMemoryBridge } from "./memory-bridge.js";
import { promptWithMemory } from "./memory-continuation.js";
import { reportFailure } from "../../shared/operation-diagnostics.js";
import { harnessPromptFailure, type HarnessRun } from "../../shared/harness/contracts.js";
import type { ContextOccupancyObservation } from "../../shared/harness/context-budget.js";
import type { TokenCount } from "../../shared/engine/types.js";
import { runKey, type Execution, type StoredRun, type HarnessConversationOptions } from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import { harnessDispatchGuard, stageHarnessDispatch } from "./execution-dispatch.js";
import { openHarnessTurn } from "./execution-native.js";
import { prepareHarnessPrompt } from "./execution-prompt.js";
import { ControlFailure } from "../security/control/validation.js";
import type { HarnessPrompt } from "./ports.js";
import { decode, save } from "./records.js";
import type { HarnessPrincipal } from "./registry.js";
import type { HarnessTurnStream } from "./stream-flusher.js";

export interface HarnessTurnCompletionMeta {
  usage?: TokenCount;
  context?: ContextOccupancyObservation;
  nativeSessionId?: string;
  model?: string | null;
}

export interface HarnessExecutionLifecycle {
  stopped(): boolean;
  finish(
    run: StoredRun,
    status: "complete" | "cancelled" | "error" | "uncertain",
    error?: HarnessRun["error"],
    result?: HarnessTurnCompletionMeta,
  ): Promise<void>;
  release(execution: Execution): void;
}

type RunnerOptions = Omit<
  HarnessConversationOptions,
  "attachments" | "workspace" | "bindProject" | "sourcePage" | "now"
>;

function renewHarnessLease(
  options: Pick<RunnerOptions, "metadata">,
  records: Pick<HarnessConversationStore, "fenced" | "now">,
  execution: Execution,
) {
  const run = execution.run;
  execution.heartbeat = setInterval(() => {
    void options.metadata
      .transaction(async (tx) => {
        const { current } = await records.fenced(tx, run);
        current.leaseUntil = records.now() + 60000;
        await save(tx, runKey(run.id), "run", run.owner, current);
      })
      .catch(() => {
        execution.cancelled = true;
        void execution.agent?.close();
      });
  }, 15000);
  execution.heartbeat.unref();
}

export async function runHarnessTurn(
  options: RunnerOptions,
  records: HarnessConversationStore,
  stream: HarnessTurnStream,
  lifecycle: HarnessExecutionLifecycle,
  principal: HarnessPrincipal,
  execution: Execution,
  attachments: HarnessPrompt["attachments"],
) {
  const run = execution.run;
  renewHarnessLease(options, records, execution);
  const stopped = () => Boolean(execution.cancelled || execution.finishing || lifecycle.stopped());
  const bridge = options.memory && run.memoryProjectId ? new TurnMemoryBridge(stopped) : undefined;
  try {
    const opened = await openHarnessTurn(
      options,
      records,
      principal,
      execution,
      attachments,
      lifecycle.stopped,
      bridge,
    );
    if (!opened) {
      await lifecycle.finish(run, "cancelled");
      return;
    }
    const prepared = await prepareHarnessPrompt(options, principal, run, opened);
    const { promptText, visualEvidence, currentReferences, memoryLookup, memoryMarker } = await stageHarnessDispatch(
      options,
      records,
      run,
      opened,
      prepared,
      principal,
    );
    if (lifecycle.stopped() || execution.cancelled) {
      await lifecycle.finish(run, "cancelled");
      return;
    }
    let active = false;
    const beforeDispatch = async () => {
      await harnessDispatchGuard(
        options,
        records,
        principal,
        run,
        opened,
        prepared.user.seq,
        currentReferences(),
        Boolean(memoryLookup),
      )?.();
      if (stopped()) throw new Error("Turn stopped");
      if (memoryLookup && !active) {
        bridge?.activate(opened.native.id, run.id, memoryLookup);
        active = true;
      }
    };
    const result = await promptWithMemory(
      opened.agent,
      [
        opened.native,
        {
          text: promptText,
          ...(memoryLookup ? { memoryLookup } : {}),
          projectId: opened.conversation.projectId ?? undefined,
          attachments,
          ...(visualEvidence.length ? { visualEvidence } : {}),
          beforeDispatch,
          model: run.model,
          effort: run.effort,
          operationId: run.id,
        },
        (event) => stream.event(execution, event),
      ],
      memoryMarker,
      stopped,
    );
    execution.finishing = true;
    await execution.steering?.catch(() => {});
    await stream.flush(execution);
    await lifecycle.finish(
      run,
      execution.cancelled || result.stopReason === "cancelled" ? "cancelled" : "complete",
      undefined,
      {
        usage: result.usage,
        context: result.context,
        nativeSessionId: opened.native.id,
        model: run.model ?? opened.info.currentModel ?? null,
      },
    );
  } catch (error) {
    execution.finishing = true;
    await execution.steering?.catch(() => {});
    try {
      await stream.flush(execution);
    } catch {}
    const budget = error instanceof ControlFailure && error.code === "budget";
    const current = decode<HarnessRun>(await options.metadata.read(runKey(run.id)));
    const { uncertain, code } = budget
      ? { uncertain: false, code: "budget" as const }
      : harnessPromptFailure(error, current?.status === "dispatching" || current?.status === "running");
    await lifecycle
      .finish(
        run,
        uncertain ? "uncertain" : execution.cancelled ? "cancelled" : "error",
        uncertain ? "deliveryUncertain" : code,
      )
      .catch(() => {});
  } finally {
    await bridge?.close().catch((error) => reportFailure("harness.memory.close", error));
    if (execution.heartbeat) clearInterval(execution.heartbeat);
    if (execution.timer) clearTimeout(execution.timer);
    await execution.agent?.close().catch(() => {});
    lifecycle.release(execution);
  }
}
