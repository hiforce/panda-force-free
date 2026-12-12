import type { ApplicationToolEngine } from "../../shared/engine/application-tools.js";
import type { ChargeTarget } from "../security/control/admission.js";
import type { HarnessRuntime } from "../../shared/harness/contracts.js";
import type { Admission } from "../security/control/admission.js";
import type { HarnessAgent } from "./ports.js";

export function guardDirectEngine(
  engine: ApplicationToolEngine,
  gate: Admission | undefined,
  target: ChargeTarget,
): ApplicationToolEngine {
  if (!gate) return engine;
  return {
    ...engine,
    run: (input, callbacks) =>
      gate.run(target, callbacks.signal, (signal) => engine.run(input, { ...callbacks, signal })),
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
            await admission.assert(target);
            return steering.send(session, input);
          },
        }
      : undefined,
    prompt(session, input, emit) {
      return admission.run(target, undefined, async (signal) => {
        const cancel = () => {
          void agent.cancel(session).catch(() => undefined);
        };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          return await agent.prompt(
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
        } finally {
          signal.removeEventListener("abort", cancel);
        }
      });
    },
  };
}
