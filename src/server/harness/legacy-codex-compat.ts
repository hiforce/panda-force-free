import { LEGACY_RUNTIME_ID } from "../../shared/harness/descriptor.js";
import { createHash, randomUUID } from "node:crypto";
import type {
  ApplicationLegacySessionClaimOptions,
  ApplicationLegacySessionResolution,
  ApplicationSessionDeleteReceiptStatus,
  ApplicationSessionForgetOptions,
  ApplicationToolEngine,
} from "../../shared/engine/application-tools.js";
import { HarnessError, type HarnessRuntime } from "../../shared/harness/contracts.js";
import type {
  ApplicationRuntimePurpose,
  ApplicationRuntimeScope,
  ApplicationRuntimeSelection,
} from "../engines/application-tools/runtime-port.js";
import type { HarnessMetadata } from "./ports.js";
import { decode, save } from "./records.js";

export const LEGACY_CODEX_RUNTIME_ID = LEGACY_RUNTIME_ID;

export interface LegacyCompatibleProfile {
  readonly id: string;
  readonly applicationCompatible?: boolean;
}

export function isLegacyCodexRuntimeId(runtimeId: string): boolean {
  return runtimeId === LEGACY_CODEX_RUNTIME_ID;
}

/**
 * Legacy application-audience compatibility: the default Codex profile remains usable by non-admin members
 * in application scopes while preventing secondary operator-created runtimes from bypassing access controls.
 */
export function isLegacyApplicationCompatible(
  runtime: Pick<HarnessRuntime, "id" | "profileId">,
  profile?: Pick<LegacyCompatibleProfile, "applicationCompatible">,
): boolean {
  if (profile?.applicationCompatible !== undefined) {
    return profile.applicationCompatible === true && runtime.id === runtime.profileId;
  }
  return runtime.id === LEGACY_CODEX_RUNTIME_ID && runtime.profileId === LEGACY_CODEX_RUNTIME_ID;
}

export function isLegacyApplicationProfile(
  profileId: string,
  profile?: Pick<LegacyCompatibleProfile, "applicationCompatible">,
): boolean {
  if (profile?.applicationCompatible !== undefined) return profile.applicationCompatible === true;
  return profileId === LEGACY_CODEX_RUNTIME_ID;
}

/** Resolve the legacy application-compatible profile ID only when one is explicitly registered; never pick an arbitrary profile key. */
export function resolveLegacyDefaultApplicationRuntimeId(
  profiles: ReadonlyMap<string, LegacyCompatibleProfile>,
): string | undefined {
  for (const profile of profiles.values()) {
    if (profile.applicationCompatible === true) return profile.id;
  }
  const fallback = profiles.get(LEGACY_CODEX_RUNTIME_ID);
  if (fallback && fallback.applicationCompatible !== false) return fallback.id;
  return undefined;
}

/** Resolve the default application runtime ID from already-filtered, authorized, scope-valid runtimes. */
export function resolveDefaultApplicationRuntimeId(
  profiles: ReadonlyMap<string, LegacyCompatibleProfile>,
  runtimes: readonly Pick<HarnessRuntime, "id" | "profileId">[],
): string {
  const compatible = runtimes.find((runtime) =>
    isLegacyApplicationCompatible(runtime, profiles.get(runtime.profileId)),
  );
  return compatible?.id ?? runtimes[0]?.id ?? "";
}

export interface ApplicationSessionBinding {
  readonly owner: string;
  readonly sessionId: string;
  readonly runtimeId: string;
  readonly profileId: string;
  readonly purpose?: ApplicationRuntimePurpose;
  readonly scope?: ApplicationRuntimeScope;
  readonly bindingId?: string;
  readonly deletingBy?: string;
  readonly updatedAt: number;
}

export function isEphemeralApplicationSessionId(sessionId: string): boolean {
  return sessionId.startsWith("app-");
}

export function appSessionKey(owner: string, sessionId: string): string {
  return (
    "app-session:" +
    createHash("sha256")
      .update(JSON.stringify([owner, sessionId]))
      .digest("hex")
  );
}

export function matchesApplicationSessionPurpose(
  binding: Pick<ApplicationSessionBinding, "purpose" | "scope">,
  purpose: ApplicationRuntimePurpose,
): boolean {
  if (binding.purpose) return binding.purpose === purpose;
  if (binding.scope) return binding.scope === purpose || (binding.scope === "bots" && purpose === "bot-chat");
  return false;
}

export async function readApplicationSessionBinding(
  metadata: HarnessMetadata,
  owner: string,
  sessionId: string,
): Promise<ApplicationSessionBinding | null> {
  if (!sessionId || isEphemeralApplicationSessionId(sessionId)) return null;
  const record = decode<ApplicationSessionBinding>(await metadata.read(appSessionKey(owner, sessionId)));
  if (!record || record.owner !== owner || record.sessionId !== sessionId || !record.runtimeId) return null;
  return record;
}

export async function writeApplicationSessionBinding(
  metadata: HarnessMetadata,
  binding: Omit<ApplicationSessionBinding, "updatedAt" | "bindingId" | "deletingBy"> & {
    readonly purpose: ApplicationRuntimePurpose;
  },
  options?: { readonly expectNewSession?: boolean; readonly expectedBindingId?: string },
): Promise<string | undefined> {
  if (!binding.sessionId || isEphemeralApplicationSessionId(binding.sessionId)) return undefined;
  return metadata.transaction(async (tx) => {
    const key = appSessionKey(binding.owner, binding.sessionId);
    const existing = decode<ApplicationSessionBinding>(await tx.get(key));
    if (existing) {
      if (
        options?.expectNewSession ||
        existing.owner !== binding.owner ||
        existing.sessionId !== binding.sessionId ||
        existing.runtimeId !== binding.runtimeId ||
        existing.profileId !== binding.profileId ||
        !matchesApplicationSessionPurpose(existing, binding.purpose) ||
        existing.deletingBy ||
        (options?.expectedBindingId && existing.bindingId !== options.expectedBindingId)
      ) {
        throw new HarnessError("conflict", 409);
      }
      if (existing.purpose === binding.purpose && existing.bindingId) return existing.bindingId;
    } else if (options?.expectedBindingId) {
      throw new HarnessError("notFound", 404);
    }
    const bindingId = existing?.bindingId ?? randomUUID();
    await save(tx, key, "app-session", binding.owner, {
      ...binding,
      bindingId,
      updatedAt: Date.now(),
    });
    return bindingId;
  });
}

export async function resolveExistingApplicationSessionRuntime(
  metadata: HarnessMetadata,
  owner: string,
  sessionId: string,
  explicitRuntimeId: string | undefined,
  purpose: ApplicationRuntimePurpose,
  expectedBindingId?: string,
): Promise<{ readonly runtimeId: string; readonly bindingId: string }> {
  return metadata.transaction(async (tx) => {
    const key = appSessionKey(owner, sessionId);
    const binding = decode<ApplicationSessionBinding>(await tx.get(key));
    if (!binding || binding.owner !== owner || binding.sessionId !== sessionId || !binding.runtimeId) {
      throw new HarnessError("notFound", 404);
    }
    if (binding.deletingBy) throw new HarnessError("conflict", 409);
    if (explicitRuntimeId && binding.runtimeId !== explicitRuntimeId) throw new HarnessError("conflict", 409);
    if (!matchesApplicationSessionPurpose(binding, purpose)) throw new HarnessError("conflict", 409);
    if (expectedBindingId && binding.bindingId !== expectedBindingId) throw new HarnessError("conflict", 409);
    if (binding.bindingId) return { runtimeId: binding.runtimeId, bindingId: binding.bindingId };
    const bindingId = randomUUID();
    await save(tx, key, "app-session", owner, {
      ...binding,
      bindingId,
      updatedAt: Date.now(),
    });
    return { runtimeId: binding.runtimeId, bindingId };
  });
}

export async function claimLegacyApplicationSession(
  metadata: HarnessMetadata,
  owner: string,
  sessionId: string,
  runtime: Pick<HarnessRuntime, "id" | "profileId">,
  purpose: ApplicationRuntimePurpose,
  scopeName: ApplicationRuntimeScope | undefined,
  allowLegacyBackfill: boolean,
  options?: ApplicationLegacySessionClaimOptions,
): Promise<ApplicationLegacySessionResolution> {
  if (!sessionId || isEphemeralApplicationSessionId(sessionId)) throw new HarnessError("notFound", 404);
  return metadata.transaction(async (tx): Promise<ApplicationLegacySessionResolution> => {
    const key = appSessionKey(owner, sessionId);
    const existing = decode<ApplicationSessionBinding>(await tx.get(key));
    if (existing) {
      if (
        existing.owner !== owner ||
        existing.sessionId !== sessionId ||
        existing.runtimeId !== runtime.id ||
        existing.profileId !== runtime.profileId ||
        !matchesApplicationSessionPurpose(existing, purpose) ||
        existing.deletingBy
      ) {
        throw new HarnessError("conflict", 409);
      }
      if (existing.purpose === purpose && existing.bindingId) return "resume";
    } else if (!allowLegacyBackfill) {
      if (options?.allowStartFresh) return "startFresh";
      throw new HarnessError("notFound", 404);
    }
    await save(tx, key, "app-session", owner, {
      owner,
      sessionId,
      runtimeId: runtime.id,
      profileId: runtime.profileId,
      purpose,
      ...(scopeName ? { scope: scopeName } : {}),
      bindingId: existing?.bindingId ?? randomUUID(),
      updatedAt: Date.now(),
    });
    return "resume";
  });
}

export function createSessionBindingTracker(
  metadata: HarnessMetadata,
  owner: string,
  runtime: Pick<HarnessRuntime, "id" | "profileId">,
  purpose: ApplicationRuntimePurpose,
  scopeName?: ApplicationRuntimeScope,
  resumed?: { readonly sessionId: string; readonly bindingId: string },
): (sessionId: string) => Promise<string | undefined> {
  let boundSessionId: string | null = null;
  let boundBindingId: string | undefined;
  return async (sessionId: string) => {
    if (!sessionId || isEphemeralApplicationSessionId(sessionId)) return undefined;
    if (sessionId === boundSessionId) return boundBindingId;
    const isResumed = Boolean(resumed && sessionId === resumed.sessionId);
    const bindingId = await writeApplicationSessionBinding(
      metadata,
      {
        owner,
        sessionId,
        runtimeId: runtime.id,
        profileId: runtime.profileId,
        purpose,
        ...(scopeName ? { scope: scopeName } : {}),
      },
      isResumed ? { expectedBindingId: resumed!.bindingId } : { expectNewSession: true },
    );
    boundSessionId = sessionId;
    boundBindingId = bindingId;
    return bindingId;
  };
}

export interface LegacyCodexApplicationAdapterOptions {
  metadata: HarnessMetadata;
  scopeName?: ApplicationRuntimeScope;
  requireRuntime(owner: string, runtimeId: string): Promise<HarnessRuntime>;
  resolveSelection(): Promise<Required<ApplicationRuntimeSelection>>;
  forgetSession(sessionId: string, options?: ApplicationSessionForgetOptions): Promise<void>;
  inspectForgetReceipt(
    sessionId: string,
    cleanupId: string,
    bindingId?: string,
  ): Promise<ApplicationSessionDeleteReceiptStatus>;
  acknowledgeForget(sessionId: string, cleanupId: string): Promise<void>;
  createCodexEngine(
    selection: ApplicationRuntimeSelection,
    directory: string,
    purpose: ApplicationRuntimePurpose,
  ): ApplicationToolEngine;
}

/**
 * Adapts the default legacy Codex application engine behind the unified ApplicationRuntimePort contract:
 * preserves persistent native session identity/usage while enforcing cancellation, ownership and durable session bindings.
 */
export function createLegacyDefaultApplicationEngine(
  options: LegacyCodexApplicationAdapterOptions,
  owner: string,
  runtimeId: string,
  selection: ApplicationRuntimeSelection,
  directory: string,
  purpose: ApplicationRuntimePurpose,
): ApplicationToolEngine {
  const base = options.createCodexEngine(selection, directory, purpose);
  return {
    ...base,
    async resolveTarget() {
      const selected = await options.resolveSelection();
      await options.requireRuntime(owner, selected.runtimeId);
      return { runtimeId: selected.runtimeId, persistentSession: base.persistentSession !== false };
    },
    async claimLegacySession(sessionId, claimOptions) {
      const runtime = await options.requireRuntime(owner, runtimeId);
      return claimLegacyApplicationSession(
        options.metadata,
        owner,
        sessionId,
        runtime,
        purpose,
        options.scopeName,
        true,
        claimOptions,
      );
    },
    async forget(id, forgetOptions) {
      await options.forgetSession(id, forgetOptions);
    },
    async inspectForgetReceipt(id, cleanupId, bindingId) {
      return options.inspectForgetReceipt(id, cleanupId, bindingId);
    },
    async acknowledgeForget(id, cleanupId) {
      await options.acknowledgeForget(id, cleanupId);
    },
    async run(input, callbacks) {
      callbacks.signal.throwIfAborted();
      const runtime = await options.requireRuntime(owner, runtimeId);
      callbacks.signal.throwIfAborted();
      let resumed: { readonly sessionId: string; readonly bindingId: string } | undefined;
      if (input.sessionId) {
        const resolved = await resolveExistingApplicationSessionRuntime(
          options.metadata,
          owner,
          input.sessionId,
          runtime.id,
          purpose,
          input.bindingId,
        );
        resumed = { sessionId: input.sessionId, bindingId: resolved.bindingId };
      }
      callbacks.signal.throwIfAborted();
      const selected = await options.resolveSelection();
      callbacks.signal.throwIfAborted();
      const engine = options.createCodexEngine(selected, directory, purpose);
      const persistSession = Boolean((input.persistent || input.sessionId) && engine.persistentSession !== false);
      const bindSession = persistSession
        ? createSessionBindingTracker(options.metadata, owner, runtime, purpose, options.scopeName, resumed)
        : undefined;
      const result = await engine.run(input, {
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
    },
  };
}
