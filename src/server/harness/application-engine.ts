import { randomUUID } from "node:crypto";
import type { ApplicationRunScope, ApplicationToolEngine } from "../../shared/engine/application-tools.js";
import { HarnessError, type HarnessRuntime } from "../../shared/harness/contracts.js";
import { ActiveRunBudget, type RunBudgetClock } from "../engines/active-budget.js";
import type {
  ApplicationRuntimePort,
  ApplicationRuntimePurpose,
  ApplicationRuntimeScope,
  ApplicationRuntimeSelection,
} from "../engines/application-tools/runtime-port.js";
import { nativeOutputReader } from "../engines/native-output-files.js";
import { applicationMcp } from "./application-mcp.js";
import { harnessApplicationPrompts } from "./application-prompts.js";
import type { HarnessAgent } from "./ports.js";
import type { HarnessPrincipal, HarnessRegistry } from "./registry.js";
import { openHarnessApplicationWorkspace, type ApplicationWorkspaceOptions } from "./workspaces.js";

export interface HarnessApplicationEngineOptions extends ApplicationWorkspaceOptions {
  registry: HarnessRegistry;
  principal(owner: string): Promise<HarnessPrincipal>;
  runClock?: RunBudgetClock;
  codex(
    selection: ApplicationRuntimeSelection,
    directory: string,
    purpose: ApplicationRuntimePurpose,
  ): ApplicationToolEngine;
}

type ResolveRuntime = ApplicationRuntimePort["resolve"];
type RunInput = Parameters<ApplicationToolEngine["run"]>[0];
type RunCallbacks = Parameters<ApplicationToolEngine["run"]>[1];

interface NativeRun {
  runtime: HarnessRuntime;
  owner: string;
  directory: string;
  purpose: ApplicationRuntimePurpose;
  scopeName?: ApplicationRuntimeScope;
  resolve(): ReturnType<ResolveRuntime>;
}

async function runNativeApplication(
  options: HarnessApplicationEngineOptions,
  request: NativeRun,
  input: RunInput,
  callbacks: RunCallbacks,
): ReturnType<ApplicationToolEngine["run"]> {
  const { registry } = options;
  const { owner, directory, purpose, scopeName, runtime } = request;
  const creation = purpose === "creation";
  const inactive = new AbortController();
  const budget = creation ? new ActiveRunBudget(600000, () => inactive.abort(), options.runClock) : undefined;
  const timeout = budget ? inactive.signal : AbortSignal.timeout(180000);
  const signal = AbortSignal.any([callbacks.signal, timeout]);
  let scope: ApplicationRunScope | null = null;
  let agent: HarnessAgent | undefined;
  let toolCalls = 0;
  let resumeUpdates: (() => void) | undefined;
  let bridge: Awaited<ReturnType<typeof applicationMcp>> | undefined;
  let isolated: Awaited<ReturnType<typeof openHarnessApplicationWorkspace>> | undefined;
  const abort = () => {
    void agent?.close().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    if (registry.isolatesApplicationWorkspace(runtime.profileId))
      isolated = await openHarnessApplicationWorkspace(
        options,
        registry.usesHostSocket(runtime.profileId),
        "application-",
      );
    signal.throwIfAborted();
    const cwd = isolated?.cwd ?? directory;
    if (creation && isolated && callbacks.nativeFiles) {
      const readOutput = await nativeOutputReader(cwd);
      signal.throwIfAborted();
      callbacks.nativeFiles(readOutput);
    }
    signal.throwIfAborted();
    bridge = await applicationMcp(
      input.tools,
      {
        ...callbacks,
        signal,
        async call(call) {
          budget?.refresh();
          const resume = budget?.hold();
          toolCalls++;
          try {
            return await callbacks.call(call);
          } finally {
            budget?.refresh();
            resume?.();
            if (!--toolCalls) resumeUpdates?.();
          }
        },
      },
      () => scope,
    );
    signal.throwIfAborted();
    const principal = await options.principal(owner);
    signal.throwIfAborted();
    const opened = await registry.agent(principal, runtime.id, "application-" + randomUUID(), cwd, {
      application: {
        instructions: input.instructions,
        mcpServer: bridge.mcpServer,
        scope: scopeName,
        nativeOutput: creation && !!isolated && !!callbacks.nativeFiles,
        toolNames: input.tools.map(({ name }) => name),
      },
    });
    agent = opened.agent;
    signal.throwIfAborted();
    const native = await agent.create(cwd, {
      permissionMode: scopeName === "project-memory" ? "ask" : "always-approve",
    });
    // Native Qwen discovers its HTTP MCP tools asynchronously after session/new.
    // Do not dispatch the model prompt before it has enumerated the task's tools.
    if (runtime.kind === "qwen-code" && input.tools.length) await bridge.waitForTools(signal);
    signal.throwIfAborted();
    const { model, effort } = await request.resolve();
    signal.throwIfAborted();
    scope = { sessionId: "app-" + randomUUID(), runId: randomUUID() };
    await callbacks.session?.(scope.sessionId);
    await callbacks.started(scope);
    signal.throwIfAborted();
    return await harnessApplicationPrompts({
      agent,
      native,
      scope,
      callbacks,
      signal,
      prompt: input.prompt,
      model,
      effort: effort || null,
      creation,
      reportUsage: scopeName === "project-memory",
      toolBusy: () => toolCalls > 0,
      onToolIdle: (wake) => {
        resumeUpdates = wake;
      },
      activity: () => budget?.refresh(),
    });
  } catch (error) {
    // Closing ACP after a deadline may surface a transport failure.
    if (timeout.aborted && !callbacks.signal.aborted)
      throw Object.assign(new Error(budget ? "Application engine inactive" : "Application engine deadline exceeded"), {
        code: budget ? "APPLICATION_ENGINE_INACTIVE" : "APPLICATION_ENGINE_DEADLINE",
      });
    throw error;
  } finally {
    budget?.close();
    signal.removeEventListener("abort", abort);
    try {
      await agent?.close();
    } finally {
      try {
        await bridge?.close();
      } finally {
        await isolated?.cleanup();
      }
    }
  }
}

function applicationScope(purpose: ApplicationRuntimePurpose): ApplicationRuntimeScope | undefined {
  if (purpose === "bot-chat") return "bots";
  if (purpose === "bots" || purpose === "creation" || purpose === "project-memory") return purpose;
}

export function createApplicationEngine(
  options: HarnessApplicationEngineOptions,
  resolve: ResolveRuntime,
): ApplicationRuntimePort["engine"] {
  const { registry } = options;
  return (owner, selection, directory, purpose) => {
    const runtimeId = selection.runtimeId || "codex";
    const scopeName = applicationScope(purpose);
    const resolveSelection = () => resolve(owner, selection, scopeName);
    if (runtimeId === "codex") {
      const engine = options.codex(selection, directory, purpose);
      return {
        ...engine,
        async run(input, callbacks) {
          return options.codex(await resolveSelection(), directory, purpose).run(input, callbacks);
        },
      };
    }

    const directEngine = (runtime: HarnessRuntime, selected: ApplicationRuntimeSelection) => {
      if (runtime.profileId === "codex") return options.codex(selected, directory, purpose);
      return registry.applicationEngine(runtime.profileId)?.(selected, directory, purpose);
    };
    return {
      id: "harness-" + runtimeId,
      persistentSession: false,
      async forget(id) {
        if (id.startsWith("app-")) return;
        const runtime = await registry.require(await options.principal(owner), runtimeId, "application");
        const engine = directEngine(runtime, selection);
        if (!engine) throw new HarnessError("invalidInput");
        await engine.forget?.(id);
      },
      async run(input, callbacks) {
        callbacks.signal.throwIfAborted();
        if (
          scopeName === "project-memory" &&
          (input.sessionId ||
            input.persistent ||
            input.tools.some(({ name }) => name !== "panda_memory_context" && name !== "panda_memory_submit"))
        )
          throw new HarnessError("capabilityUnavailable", 409);
        const runtime = await registry.require(await options.principal(owner), runtimeId, "application");
        callbacks.signal.throwIfAborted();
        if (!registry.allowsApplication(runtime, scopeName)) throw new HarnessError("capabilityUnavailable", 409);
        if (runtime.profileId === "codex" || registry.applicationEngine(runtime.profileId)) {
          const selected = await resolveSelection();
          callbacks.signal.throwIfAborted();
          return directEngine(runtime, selected)!.run(input, callbacks);
        }
        return runNativeApplication(
          options,
          { runtime, owner, directory, purpose, scopeName, resolve: resolveSelection },
          input,
          callbacks,
        );
      },
    };
  };
}
