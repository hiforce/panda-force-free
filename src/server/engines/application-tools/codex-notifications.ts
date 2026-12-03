import { applicationRunFailure } from "../../../shared/engine/application-failure.js";
import type {
  ApplicationRunCallbacks,
  ApplicationRunFailure,
  ApplicationRunScope,
} from "../../../shared/engine/application-tools.js";
import { applicationVisibleEvents } from "../../../shared/engine/application-visible-events.js";
import type { EngineEnvelope } from "../../../shared/engine/contracts.js";
import { isRecord } from "../../../shared/records.js";

type Terminal = { status: "completed" | "failed" | "interrupted"; failure?: ApplicationRunFailure };
export type CodexApplicationResult = ApplicationRunScope & Terminal;

type RunState = {
  scope: ApplicationRunScope | null;
  bound: boolean;
  stopping: boolean;
};
type Notification = { method: string; params: Record<string, unknown> };

const usageMethod = "thread/tokenUsage/updated";
const visibleMethods = new Set(["item/agentMessage/delta", "item/completed", usageMethod]);

function matchesOwnedProgress(message: EngineEnvelope, scope: ApplicationRunScope | null) {
  const { method, params } = message;
  return Boolean(
    scope?.runId &&
    params?.threadId === scope.sessionId &&
    (params.turnId === scope.runId || method === usageMethod) &&
    (method?.startsWith("item/") || method === "turn/plan/updated" || method === usageMethod),
  );
}

function readTerminal(params: Record<string, unknown>) {
  const turn = params.turn;
  if (!isRecord(turn) || typeof turn.id !== "string") return;
  const { status } = turn;
  if (status !== "completed" && status !== "failed" && status !== "interrupted") return;
  const terminal: Terminal = status === "failed" ? { status, failure: applicationRunFailure(turn.error) } : { status };
  return { id: turn.id, terminal };
}

/** Application events stay private to their connection and are released only after the turn is bound. */
export function codexRunNotifications(options: {
  state(): RunState;
  complete(result: CodexApplicationResult): void;
  dispatch(message: EngineEnvelope): Promise<void>;
  callbacks: Pick<ApplicationRunCallbacks, "event" | "message">;
  progress?: () => void;
}) {
  const { callbacks } = options;
  const visible = applicationVisibleEvents((event) => {
    void Promise.resolve(callbacks.event?.(event)).catch(() => {});
  });
  const earlyVisible: Notification[] = [];
  const earlyCompletions = new Map<string, Terminal>();

  function publish(event: Notification, scope: ApplicationRunScope) {
    if (event.method === usageMethod || event.params.turnId === scope.runId) visible(event.method, event.params);
  }

  function publishMessage(params: Record<string, unknown>) {
    const item = params.item;
    if (isRecord(item) && item.type === "agentMessage" && typeof item.text === "string" && item.text.trim())
      void Promise.resolve(callbacks.message?.(item.text.slice(0, 8000))).catch(() => {});
  }

  function publishOrBuffer(event: Notification, scope: ApplicationRunScope, bound: boolean) {
    if (!bound) {
      if (earlyVisible.length < 128 && JSON.stringify(event.params).length <= 65536) earlyVisible.push(event);
      return;
    }
    publish(event, scope);
    if (event.method === "item/completed" && event.params.turnId === scope.runId && !options.state().stopping)
      publishMessage(event.params);
  }

  function completeOrBuffer(params: Record<string, unknown>, scope: ApplicationRunScope, bound: boolean) {
    const response = readTerminal(params);
    if (!response) return;
    if (bound && response.id === scope.runId) options.complete({ ...scope, ...response.terminal });
    else if (!bound && earlyCompletions.size < 8) earlyCompletions.set(response.id, response.terminal);
  }

  return {
    receive(message: EngineEnvelope) {
      const current = options.state();
      if (options.progress && !current.stopping && matchesOwnedProgress(message, current.scope)) options.progress();
      const { id, method, params } = message;
      if (id !== undefined && method) {
        void options.dispatch(message);
        return;
      }
      const { scope, bound, stopping } = options.state();
      if (!scope || !params || params.threadId !== scope.sessionId || !method) return;
      if (!stopping && visibleMethods.has(method)) publishOrBuffer({ method, params }, scope, bound);
      if (method === "turn/completed") completeOrBuffer(params, scope, bound);
    },
    publishBuffered(scope: ApplicationRunScope) {
      for (const event of earlyVisible) publish(event, scope);
      earlyVisible.length = 0;
    },
    completeBuffered(scope: ApplicationRunScope) {
      const cached = earlyCompletions.get(scope.runId);
      if (cached) options.complete({ ...scope, ...cached });
      earlyCompletions.clear();
    },
  };
}
