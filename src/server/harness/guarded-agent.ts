import { recover } from "../../shared/operation-diagnostics.js";
import type { ApplicationToolEngine } from "../../shared/engine/application-tools.js";
import type { ChargeTarget } from "../security/control/admission.js";
import type { HarnessRuntime } from "../../shared/harness/contracts.js";
import type { Admission } from "../security/control/admission.js";
import type { HarnessAgent } from "./ports.js";

function tokens(usage?: import("../../shared/engine/types.js").TokenCount) {
  if (!usage) return;
  return (
    usage.totalTokens ??
    (usage.inputTokens !== undefined && usage.outputTokens !== undefined
      ? usage.inputTokens + usage.outputTokens
      : undefined)
  );
}
export function guardDirectEngine(
  engine: ApplicationToolEngine,
  gate: Admission | undefined,
  target: ChargeTarget,
): ApplicationToolEngine {
  if (!gate) return engine;
  return {
    ...engine,
    run: (input, callbacks) => {
      const meter = { actual: { tokens: undefined as number | undefined }, failed: false, uncertain: false };
      return gate.run(
        target,
        callbacks.signal,
        async (signal) => {
          const result = await engine.run(input, {
            ...callbacks,
            signal,
            event: (event) => {
              if (event.kind === "usage") meter.actual.tokens = tokens(input.sessionId ? undefined : event.usage.total);
              return callbacks.event?.(event);
            },
          });
          meter.failed = result.status !== "completed";
          meter.uncertain = result.status === "interrupted" && meter.actual.tokens === undefined;
          return result;
        },
        meter,
      );
    },
  };
}
export function chargeTarget(owner: string, runtime: HarnessRuntime) {
  return {
    owner,
    runtimeId: runtime.id,
    source: runtime.modelConnectorId ? "connector:" + runtime.modelConnectorId : "runtime:" + runtime.id,
  };
}
export function guardedAgent(
  agent: HarnessAgent,
  admission: Admission | undefined,
  owner: string,
  runtime: HarnessRuntime,
): HarnessAgent {
  if (!admission) return agent;
  const target = chargeTarget(owner, runtime);
  const steering = agent.steering;
  return {
    initialize: () => agent.initialize(),
    create: (...args) => agent.create(...args),
    load: (...args) => agent.load(...args),
    cancel: (session) => agent.cancel(session),
    respondPermission: (...args) => agent.respondPermission(...args),
    close: () => agent.close(),
    steering: steering
      ? {
          ready: () => steering.ready(),
          async send(session, input) {
            return admission.run({ ...target, workload: "steer" }, undefined, () => steering.send(session, input));
          },
        }
      : undefined,
    prompt(session, input, emit) {
      const meter = { actual: { tokens: undefined as number | undefined }, failed: false, uncertain: false };
      return admission.run(
        { ...target, model: input.model ?? runtime.defaultModel ?? undefined, projectId: input.projectId },
        undefined,
        async (signal) => {
          const cancel = () => {
            void agent.cancel(session).catch(recover("harness/guarded-agent#85", undefined));
          };
          signal.addEventListener("abort", cancel, { once: true });
          try {
            const result = await agent.prompt(
              session,
              {
                ...input,
                async beforeDispatch() {
                  signal.throwIfAborted();
                  await admission.assert(target);
                  await input.beforeDispatch?.();
                  signal.throwIfAborted();
                },
              },
              emit,
            );
            meter.actual.tokens = tokens(result.usage);
            meter.failed = result.stopReason === "cancelled";
            meter.uncertain = meter.failed && meter.actual.tokens === undefined;
            return result;
          } finally {
            signal.removeEventListener("abort", cancel);
          }
        },
        meter,
      );
    },
  };
}
