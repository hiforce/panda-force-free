import { isRecord } from "../../../shared/records.js";
import type {
  ApplicationRunCallbacks,
  ApplicationRunScope,
  ApplicationToolEngine,
} from "../../../shared/engine/application-tools.js";
import type {
  CodexConnection,
  CodexTransport,
  CodexTransportFactory,
  CodexTransportOptions,
} from "../codex-transport.js";
import { createCodexBridge } from "../codex-process.js";
import { ActiveRunBudget, type RunBudgetClock } from "../active-budget.js";
import { codexApplicationCalls } from "./codex-calls.js";
import { forgetCodexApplicationSession } from "./codex-forget.js";
import { codexRunNotifications, type CodexApplicationResult } from "./codex-notifications.js";
import { codexApplicationThread, codexCreationToolNamespace } from "./codex-policy.js";
import { applicationDefaultEffort, applicationDefaultModel } from "./default-model.js";
import type { ApplicationRuntimePurpose } from "./runtime-port.js";
import { rememberApplicationSession } from "./sessions.js";

type RunInput = Parameters<ApplicationToolEngine["run"]>[0];
type Options = {
  connection: CodexConnection;
  scratchDirectory: string;
  version: string;
  model?: string;
  effort?: string;
  timeoutMs?: number;
  budgetClock?: RunBudgetClock;
  purpose?: ApplicationRuntimePurpose;
};

function identity(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 128) throw new Error("Invalid application engine identity");
  return value;
}

function prepareRun(value: RunInput, options: Options) {
  const input = structuredClone(value);
  const timeoutMs =
    options.timeoutMs ??
    (options.purpose === "creation" ? 600000 : options.purpose === "project-memory" ? 165000 : 120000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 600000)
    throw new Error("Invalid application engine deadline");
  if (
    !input.prompt.trim() ||
    Buffer.byteLength(input.prompt) > 262144 ||
    Buffer.byteLength(input.instructions) > 262144 ||
    (options.purpose === "project-memory"
      ? input.sessionId !== undefined ||
        input.persistent === true ||
        input.tools.some(({ name }) => name !== "panda_memory_context" && name !== "panda_memory_submit")
      : !input.tools.length) ||
    input.tools.length > 16 ||
    new Set(input.tools.map((tool) => tool.name)).size !== input.tools.length ||
    input.tools.some((tool) => !/^[a-z][a-z0-9_]{1,63}$/.test(tool.name) || !isRecord(tool.inputSchema))
  )
    throw new Error("Invalid application engine input");
  return { input, timeoutMs };
}

function codexClientInfo(options: Options): CodexTransportOptions["clientInfo"] {
  const titles: Partial<Record<ApplicationRuntimePurpose, string>> = {
    knowledge: "PandaForce knowledge",
    "bot-chat": "PandaForce Bot chat",
    "project-memory": "PandaForce project memory",
  };
  const purpose = options.purpose ?? "creation";
  return { name: "panda-" + purpose, title: titles[purpose] ?? "PandaForce creation", version: options.version };
}

async function openThread(
  transport: CodexTransport,
  input: RunInput,
  options: Options,
  namespace?: typeof codexCreationToolNamespace,
) {
  let model = options.model;
  let effort: string | null | undefined = options.effort;
  if (effort === "" && options.purpose === "project-memory") effort = undefined;
  if (effort === "") {
    const catalog = await transport.request("model/list", { limit: 100 });
    model ||= applicationDefaultModel(catalog);
    effort = applicationDefaultEffort(catalog, model);
  }
  const policy = codexApplicationThread(options.scratchDirectory, input.instructions, input.tools, model, namespace);
  const started = await transport.request(
    input.sessionId ? "thread/resume" : "thread/start",
    input.sessionId
      ? {
          threadId: identity(input.sessionId),
          cwd: policy.cwd,
          model: policy.model,
          sandbox: policy.sandbox,
          approvalPolicy: policy.approvalPolicy,
          baseInstructions: policy.baseInstructions,
          config: policy.config,
        }
      : { ...policy, ephemeral: !input.persistent },
  );
  if (!isRecord(started) || !isRecord(started.thread)) throw new Error("Invalid application engine start");
  return { sessionId: identity(started.thread.id), effort };
}

function budgetedCallbacks(callbacks: ApplicationRunCallbacks, creation: boolean, readBudget: () => ActiveRunBudget) {
  return {
    ...callbacks,
    async call(call: Parameters<ApplicationRunCallbacks["call"]>[0]) {
      if (!creation) return callbacks.call(call);
      const budget = readBudget();
      budget.refresh();
      const resume = budget.hold();
      try {
        return await callbacks.call(call);
      } finally {
        budget.refresh();
        resume();
      }
    },
    ...(callbacks.question
      ? {
          async question(
            scope: Parameters<NonNullable<ApplicationRunCallbacks["question"]>>[0],
            questions: Parameters<NonNullable<ApplicationRunCallbacks["question"]>>[1],
          ) {
            const budget = readBudget();
            const resume = budget.hold();
            try {
              return await callbacks.question!(scope, questions);
            } finally {
              if (creation) budget.refresh();
              resume();
            }
          },
        }
      : {}),
  };
}

async function interruptOwnedTurn(transport: CodexTransport, scope: ApplicationRunScope) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      transport.request("turn/interrupt", { threadId: scope.sessionId, turnId: scope.runId }).catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 1000);
        timer.unref();
      }),
    ]);
  } catch {
    // Detach even if the transport cannot issue the interrupt.
  } finally {
    clearTimeout(timer);
  }
}

async function runCodexApplication(
  options: Options,
  factory: CodexTransportFactory,
  value: RunInput,
  callbacks: ApplicationRunCallbacks,
) {
  callbacks.signal.throwIfAborted();
  const { input, timeoutMs } = prepareRun(value, options);
  const creation = options.purpose === "creation";
  const namespace = creation ? codexCreationToolNamespace : undefined;
  let stopping = false;
  let closing = false;
  let scope: ApplicationRunScope | null = null;
  let transport!: CodexTransport;
  let budget!: ActiveRunBudget;
  let terminalObserved = false;
  let bound = false;

  const ready = Promise.withResolvers<void>();
  const completion = Promise.withResolvers<CodexApplicationResult>();
  // A start failure can settle before the main flow awaits completion.
  void completion.promise.catch(() => {});

  const stop = (error: Error) => {
    stopping = true;
    ready.resolve();
    completion.reject(error);
  };
  const abort = () => stop(new Error("Application engine interrupted"));
  const calls = codexApplicationCalls({
    tools: input.tools,
    namespace,
    callbacks: budgetedCallbacks(callbacks, creation, () => budget),
    scope: () => scope,
    ready: ready.promise,
    stopped: () => stopping || callbacks.signal.aborted,
    respond(response) {
      if (stopping || !transport?.connected) return;
      try {
        transport.sendRaw(response);
      } catch {
        stop(new Error("Application engine response failed"));
      }
    },
  });
  const notifications = codexRunNotifications({
    callbacks,
    state: () => ({ scope, bound, stopping }),
    dispatch: calls,
    complete: completion.resolve,
    ...(creation ? { progress: () => budget.refresh() } : {}),
  });
  transport = factory({
    connection: options.connection,
    defaultCwd: options.scratchDirectory,
    clientInfo: codexClientInfo(options),
    isShuttingDown: () => closing,
    onConnected() {},
    onDisconnected() {
      if (!stopping) stop(new Error("Application engine disconnected"));
    },
    onMessage: notifications.receive,
  });
  budget = new ActiveRunBudget(
    timeoutMs,
    () =>
      stop(
        Object.assign(new Error("Application engine stopped making progress"), {
          code: creation ? "APPLICATION_ENGINE_INACTIVE" : "APPLICATION_ENGINE_DEADLINE",
        }),
      ),
    options.budgetClock,
  );
  callbacks.signal.addEventListener("abort", abort, { once: true });
  if (callbacks.signal.aborted) abort();

  try {
    if (stopping) throw new Error("Application engine interrupted");
    const { sessionId, effort } = await openThread(transport, input, options, namespace);
    scope = { sessionId, runId: "" };
    rememberApplicationSession(scope.sessionId);
    await callbacks.session?.(scope.sessionId);
    if (stopping) throw new Error("Application engine interrupted");
    const running = await transport.request("turn/start", {
      threadId: scope.sessionId,
      input: [{ type: "text", text: input.prompt }],
      ...(effort !== undefined ? { effort } : {}),
    });
    if (!isRecord(running) || !isRecord(running.turn)) throw new Error("Invalid application engine run");
    scope = { ...scope, runId: identity(running.turn.id) };
    if (stopping) throw new Error("Application engine interrupted");
    await Promise.race([
      Promise.resolve(callbacks.started({ ...scope })),
      completion.promise.then(() => {
        throw new Error("Application run ended during binding");
      }),
    ]);
    bound = true;
    ready.resolve();
    notifications.publishBuffered(scope);
    await callbacks.control?.({
      async steer(prompt) {
        if (stopping || !bound || terminalObserved || !scope?.runId || callbacks.signal.aborted)
          throw new Error("Application execution closed");
        if (!prompt.trim() || Buffer.byteLength(prompt) > 262144) throw new Error("Invalid application input");
        await transport.request("turn/steer", {
          threadId: scope.sessionId,
          expectedTurnId: scope.runId,
          input: [{ type: "text", text: prompt }],
        });
      },
    });
    notifications.completeBuffered(scope);
    const result = await completion.promise;
    terminalObserved = true;
    return result;
  } finally {
    budget.close();
    stopping = true;
    ready.resolve();
    callbacks.signal.removeEventListener("abort", abort);
    // Interrupt only this owned turn. Detach even when the daemon cannot acknowledge promptly.
    if (!terminalObserved && scope?.runId && transport.connected) await interruptOwnedTurn(transport, scope);
    closing = true;
    transport.cancelRestart();
    transport.rejectPending(new Error("Application run closed"));
    transport.terminate();
  }
}

/** Persistent threads are explicit opt-ins. Each connection is detached without stopping the shared engine. */
export function createCodexApplicationEngine(
  options: Options,
  factory: CodexTransportFactory = createCodexBridge,
): ApplicationToolEngine {
  return {
    id: "codex",
    idempotentForget: true,
    forget: (sessionId) => forgetCodexApplicationSession(options, sessionId, factory),
    run: (value, callbacks) => runCodexApplication(options, factory, value, callbacks),
  };
}
