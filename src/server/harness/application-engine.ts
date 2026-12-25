import { guardDirectEngine, chargeTarget } from "./guarded-agent.js";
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
import {
  claimLegacyApplicationSession,
  createLegacyDefaultApplicationEngine,
  createSessionBindingTracker,
  resolveExistingApplicationSessionRuntime,
} from "./legacy-codex-compat.js";
import type { HarnessAgent } from "./ports.js";
import type { HarnessPrincipal, HarnessRegistry } from "./registry.js";
import {
  acknowledgeApplicationSessionDeletion,
  forgetApplicationSession,
  inspectApplicationSessionDeleteReceipt,
} from "./session-cleanup.js";
import { openHarnessApplicationWorkspace, type ApplicationWorkspaceOptions } from "./workspaces.js";

export interface HarnessApplicationEngineOptions extends ApplicationWorkspaceOptions {
  registry: HarnessRegistry;
  principal(owner: string): Promise<HarnessPrincipal>;
  now?: () => number;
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
  let allowImages = runtime.creationImageUnderstanding !== false;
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
            const result = await callbacks.call(call);
            return creation && !allowImages && result.images ? { ...result, images: [] } : result;
          } finally {
            budget?.refresh();
            resume?.();
            if (!--toolCalls) resumeUpdates?.();
          }
        },
      },
      () => scope,
      runtime.kind === "antigravity" && registry.usesHostSocket(runtime.profileId)
        ? cwd + "/.panda-mcp.sock"
        : undefined,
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
        ...(input.tools.length ? { waitForToolDiscovery: () => bridge!.waitForTools(signal) } : {}),
      },
    });
    agent = opened.agent;
    signal.throwIfAborted();
    const native = await agent.create(cwd, {
      permissionMode: scopeName === "project-memory" ? "ask" : "always-approve",
    });
    signal.throwIfAborted();
    const { model, effort } = await request.resolve();
    if (creation) {
      const view = registry.view(runtime);
      const selected = view.models.find((m) => m.id === model);
      if (selected?.creationTools === false) throw new HarnessError("capabilityUnavailable", 409);
      allowImages = allowImages && selected?.imageInput !== false && view.capabilities?.imageInput === true;
    }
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
    const legacyId = registry.legacyDefaultApplicationRuntimeId();
    const explicitId = selection.runtimeId;
    const scopeName = applicationScope(purpose);
    const resolveSelection = () => resolve(owner, selection, scopeName);
    const requireAuthorizedRuntime = async (actor: string, id: string) => {
      const runtime = await registry.require(await options.principal(actor), id, "application");
      if (!registry.allowsApplication(runtime, scopeName)) throw new HarnessError("capabilityUnavailable", 409);
      return runtime;
    };
    const directEngine = (runtime: HarnessRuntime, selected: ApplicationRuntimeSelection) => {
      if (registry.isLegacyApplicationProfile(runtime.profileId)) return options.codex(selected, directory, purpose);
      return registry.applicationEngine(runtime.profileId)?.(selected, directory, purpose);
    };
    const forgetSession = (
      sessionId: string,
      forgetOptions?: Parameters<NonNullable<ApplicationToolEngine["forget"]>>[1],
    ) =>
      forgetApplicationSession({
        metadata: registry.metadata,
        owner,
        sessionId,
        explicitRuntimeId: explicitId,
        purpose,
        scopeName,
        options: forgetOptions,
        now: options.now,
        verifyPrincipal: async () => {
          await options.principal(owner);
        },
        requireRuntime: (id) => requireAuthorizedRuntime(owner, id),
        isLegacyProfile: (profileId) => registry.isLegacyApplicationProfile(profileId),
        resolveEngine: (runtime) => directEngine(runtime, { ...selection, runtimeId: runtime.id }),
      });
    const inspectForgetReceipt = (sessionId: string, cleanupId: string, bindingId?: string) =>
      inspectApplicationSessionDeleteReceipt({
        metadata: registry.metadata,
        owner,
        sessionId,
        cleanupId,
        bindingId,
        explicitRuntimeId: explicitId,
        purpose,
        now: options.now,
        verifyPrincipal: async () => {
          await options.principal(owner);
        },
      });
    const acknowledgeForget = (sessionId: string, cleanupId: string) =>
      acknowledgeApplicationSessionDeletion({
        metadata: registry.metadata,
        owner,
        sessionId,
        cleanupId,
        explicitRuntimeId: explicitId,
        purpose,
        now: options.now,
        verifyPrincipal: async () => {
          await options.principal(owner);
        },
      });
    if (legacyId && explicitId === legacyId) {
      return createLegacyDefaultApplicationEngine(
        {
          metadata: registry.metadata,
          scopeName,
          requireRuntime: requireAuthorizedRuntime,
          resolveSelection,
          forgetSession,
          inspectForgetReceipt,
          acknowledgeForget,
          createCodexEngine: (...args) =>
            guardDirectEngine(options.codex(...args), registry.admission, {
              owner,
              runtimeId: legacyId,
              source: "runtime:" + legacyId,
              model: args[0].model,
            }),
        },
        owner,
        legacyId,
        selection,
        directory,
        purpose,
      );
    }

    return {
      id: "harness-" + (explicitId || "default"),
      persistentSession: false,
      async resolveTarget() {
        const principal = await options.principal(owner);
        const preResolved = explicitId ? undefined : await resolveSelection();
        const targetId = explicitId || preResolved!.runtimeId;
        const runtime = await registry.require(principal, targetId, "application");
        if (!registry.allowsApplication(runtime, scopeName)) throw new HarnessError("capabilityUnavailable", 409);
        const selected = preResolved ?? { ...selection, runtimeId: runtime.id };
        const engine =
          legacyId && runtime.id === legacyId
            ? options.codex(selected, directory, purpose)
            : directEngine(runtime, selected);
        return {
          runtimeId: runtime.id,
          persistentSession: Boolean(engine && engine.persistentSession !== false),
        };
      },
      async claimLegacySession(sessionId, claimOptions) {
        const principal = await options.principal(owner);
        const preResolved = explicitId ? undefined : await resolveSelection();
        const targetId = explicitId || preResolved!.runtimeId;
        const runtime = await registry.require(principal, targetId, "application");
        if (!registry.allowsApplication(runtime, scopeName)) throw new HarnessError("capabilityUnavailable", 409);
        return claimLegacyApplicationSession(
          registry.metadata,
          owner,
          sessionId,
          runtime,
          purpose,
          scopeName,
          registry.isLegacyApplicationProfile(runtime.profileId),
          claimOptions,
        );
      },
      forget: forgetSession,
      inspectForgetReceipt,
      acknowledgeForget,
      async run(input, callbacks) {
        callbacks.signal.throwIfAborted();
        const principal = await options.principal(owner);
        callbacks.signal.throwIfAborted();
        let preResolved: Awaited<ReturnType<ResolveRuntime>> | undefined;
        let targetId: string;
        let resumed: { readonly sessionId: string; readonly bindingId: string } | undefined;
        if (input.sessionId) {
          const existing = await resolveExistingApplicationSessionRuntime(
            registry.metadata,
            owner,
            input.sessionId,
            explicitId,
            purpose,
            input.bindingId,
          );
          targetId = existing.runtimeId;
          resumed = { sessionId: input.sessionId, bindingId: existing.bindingId };
        } else if (explicitId) {
          targetId = explicitId;
        } else {
          preResolved = await resolveSelection();
          targetId = preResolved.runtimeId;
        }
        callbacks.signal.throwIfAborted();
        const runtime = await registry.require(principal, targetId, "application");
        callbacks.signal.throwIfAborted();
        if (!registry.allowsApplication(runtime, scopeName)) throw new HarnessError("capabilityUnavailable", 409);
        const nextSelection = preResolved
          ? async () => preResolved
          : () => resolve(owner, { ...selection, runtimeId: runtime.id }, scopeName);
        const runDirectEngine = async (engine: ApplicationToolEngine, model: string) => {
          const persistSession = Boolean((input.persistent || input.sessionId) && engine.persistentSession !== false);
          const bindSession = persistSession
            ? createSessionBindingTracker(registry.metadata, owner, runtime, purpose, scopeName, resumed)
            : undefined;
          const result = await guardDirectEngine(engine, registry.admission, {
            ...chargeTarget(owner, runtime),
            model,
          }).run(input, {
            ...callbacks,
            async session(sessionId) {
              const bindingId = await bindSession?.(sessionId);
              await callbacks.session?.(sessionId, bindingId);
            },
            async started(scope) {
              const bindingId = await bindSession?.(scope.sessionId);
              await callbacks.started(bindingId ? { ...scope, bindingId } : scope);
            },
          });
          if (result.sessionId) await bindSession?.(result.sessionId);
          return result;
        };
        if (legacyId && targetId === legacyId) {
          const selected = await nextSelection();
          callbacks.signal.throwIfAborted();
          return runDirectEngine(options.codex(selected, directory, purpose), selected.model);
        }
        if (
          scopeName === "project-memory" &&
          (input.sessionId ||
            input.persistent ||
            input.tools.some(({ name }) => name !== "panda_memory_context" && name !== "panda_memory_submit"))
        )
          throw new HarnessError("capabilityUnavailable", 409);
        if (registry.isLegacyApplicationProfile(runtime.profileId) || registry.applicationEngine(runtime.profileId)) {
          const selected = await nextSelection();
          callbacks.signal.throwIfAborted();
          return runDirectEngine(directEngine(runtime, selected)!, selected.model);
        }
        if (input.sessionId) throw new HarnessError("capabilityUnavailable", 409);
        return runNativeApplication(
          options,
          { runtime, owner, directory, purpose, scopeName, resolve: nextSelection },
          input,
          callbacks,
        );
      },
    };
  };
}
