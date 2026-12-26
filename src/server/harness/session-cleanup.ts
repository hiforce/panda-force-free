import { recover } from "../../shared/operation-diagnostics.js";
import { createHash, randomUUID } from "node:crypto";
import type {
  ApplicationSessionDeleteReceiptStatus,
  ApplicationSessionForgetOptions,
  ApplicationToolEngine,
} from "../../shared/engine/application-tools.js";
import { HarnessError, type HarnessRuntime } from "../../shared/harness/contracts.js";
import type { ApplicationRuntimePurpose, ApplicationRuntimeScope } from "../engines/application-tools/runtime-port.js";
import {
  appSessionKey,
  isEphemeralApplicationSessionId,
  matchesApplicationSessionPurpose,
  type ApplicationSessionBinding,
} from "./legacy-codex-compat.js";
import type { HarnessMetadata, HarnessMetadataTransaction } from "./ports.js";
import { decode, save } from "./records.js";

const SETTLED_RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1000;
const RECEIPT_GC_BATCH_LIMIT = 20;
const DEFAULT_CLEANUP_LEASE_MS = 30_000;
const ACTIVE_RECEIPT_KIND = "app-session-delete";
const SETTLED_RECEIPT_KIND = "app-session-delete-settled";

export interface ApplicationSessionDeleteReceipt {
  readonly cleanupId: string;
  readonly owner: string;
  readonly sessionId: string;
  readonly runtimeId: string;
  readonly profileId: string;
  readonly purpose: ApplicationRuntimePurpose;
  readonly bindingId: string;
  readonly status: "pending" | "confirmed" | "settled";
  readonly dispatchState?: "in_flight" | "uncertain";
  readonly activeLease?: string;
  readonly leaseUntil?: number;
  readonly attempts?: number;
  readonly updatedAt: number;
}

export interface ForgetApplicationSessionParams {
  readonly metadata: HarnessMetadata;
  readonly owner: string;
  readonly sessionId: string;
  readonly explicitRuntimeId?: string;
  readonly purpose: ApplicationRuntimePurpose;
  readonly scopeName?: ApplicationRuntimeScope;
  readonly options?: ApplicationSessionForgetOptions;
  readonly now?: () => number;
  verifyPrincipal(): Promise<void>;
  requireRuntime(runtimeId: string): Promise<HarnessRuntime>;
  isLegacyProfile(profileId: string): boolean;
  resolveEngine(runtime: HarnessRuntime): ApplicationToolEngine | undefined;
}

export interface AcknowledgeApplicationSessionDeletionParams {
  readonly metadata: HarnessMetadata;
  readonly owner: string;
  readonly sessionId: string;
  readonly cleanupId: string;
  readonly bindingId?: string;
  readonly explicitRuntimeId?: string;
  readonly purpose: ApplicationRuntimePurpose;
  readonly now?: () => number;
  verifyPrincipal(): Promise<void>;
}

export function appSessionDeleteReceiptKey(owner: string, cleanupId: string): string {
  return (
    "app-session-delete:" +
    createHash("sha256")
      .update(JSON.stringify([owner, cleanupId]))
      .digest("hex")
  );
}

export function appSessionDeletedBindingKey(owner: string, bindingId: string): string {
  return (
    "app-session-binding-deleted:" +
    createHash("sha256")
      .update(JSON.stringify([owner, bindingId]))
      .digest("hex")
  );
}

function matchesDeletedBindingProof(
  proof: ApplicationSessionDeleteReceipt | null,
  expected: {
    owner: string;
    sessionId: string;
    purpose: ApplicationRuntimePurpose;
    bindingId: string;
    explicitRuntimeId?: string;
  },
): boolean {
  return Boolean(
    proof &&
    proof.owner === expected.owner &&
    proof.sessionId === expected.sessionId &&
    proof.purpose === expected.purpose &&
    proof.bindingId === expected.bindingId &&
    (!expected.explicitRuntimeId || proof.runtimeId === expected.explicitRuntimeId) &&
    (proof.status === "confirmed" || proof.status === "settled"),
  );
}

async function readDeletedBindingProof(
  metadata: HarnessMetadata,
  owner: string,
  bindingId: string,
): Promise<ApplicationSessionDeleteReceipt | null> {
  if (!bindingId) return null;
  const record = decode<ApplicationSessionDeleteReceipt>(
    await metadata.read(appSessionDeletedBindingKey(owner, bindingId)),
  );
  if (!record || record.owner !== owner || record.bindingId !== bindingId || !record.runtimeId) return null;
  return record;
}

export async function readApplicationSessionDeleteReceipt(
  metadata: HarnessMetadata,
  owner: string,
  cleanupId: string,
): Promise<ApplicationSessionDeleteReceipt | null> {
  if (!cleanupId) return null;
  const record = decode<ApplicationSessionDeleteReceipt>(
    await metadata.read(appSessionDeleteReceiptKey(owner, cleanupId)),
  );
  if (!record || record.owner !== owner || record.cleanupId !== cleanupId || !record.runtimeId || !record.bindingId)
    return null;
  return record;
}

function assertReceiptMatches(
  receipt: ApplicationSessionDeleteReceipt,
  expected: {
    owner: string;
    cleanupId: string;
    sessionId: string;
    purpose: ApplicationRuntimePurpose;
    bindingId?: string;
    explicitRuntimeId?: string;
    runtimeId?: string;
    profileId?: string;
  },
) {
  if (
    receipt.owner !== expected.owner ||
    receipt.cleanupId !== expected.cleanupId ||
    receipt.sessionId !== expected.sessionId ||
    receipt.purpose !== expected.purpose ||
    (expected.bindingId && receipt.bindingId !== expected.bindingId) ||
    (expected.explicitRuntimeId && receipt.runtimeId !== expected.explicitRuntimeId) ||
    (expected.runtimeId && receipt.runtimeId !== expected.runtimeId) ||
    (expected.profileId && receipt.profileId !== expected.profileId)
  ) {
    throw new HarnessError("conflict", 409);
  }
}

async function saveReceipt(
  tx: HarnessMetadataTransaction,
  key: string,
  owner: string,
  receipt: ApplicationSessionDeleteReceipt,
) {
  const previous = await tx.get(key);
  await tx.put(
    {
      id: key,
      kind: receipt.status === "settled" ? SETTLED_RECEIPT_KIND : ACTIVE_RECEIPT_KIND,
      owner,
      revision: (previous?.revision ?? 0) + 1,
      data: JSON.stringify(receipt),
      updatedAt: receipt.updatedAt,
    },
    previous?.revision ?? null,
  );
}

async function pruneSettledReceipts(tx: HarnessMetadataTransaction, owner: string, keepKey: string, timestamp: number) {
  const cutoff = timestamp - SETTLED_RECEIPT_RETENTION_MS;
  let removed = 0;
  // Query dedicated settled-receipt index directly so unsettled pending/confirmed records can never block GC.
  const settledExpired = await tx.list(SETTLED_RECEIPT_KIND, owner, {
    limit: RECEIPT_GC_BATCH_LIMIT,
    oldestFirst: true,
    updatedThrough: cutoff,
  });
  for (const row of settledExpired) {
    if (row.id === keepKey) continue;
    const parsed = decode<ApplicationSessionDeleteReceipt>(row);
    if (parsed?.status === "settled" && parsed.updatedAt <= cutoff) {
      await tx.remove(row.id, row.revision);
      removed += 1;
    }
  }
  const remaining = RECEIPT_GC_BATCH_LIMIT - removed;
  if (remaining <= 0) return;
  // Transition scan for any legacy settled records stored under ACTIVE_RECEIPT_KIND before kind separation.
  const legacyRows = await tx.list(ACTIVE_RECEIPT_KIND, owner, {
    limit: remaining,
    oldestFirst: true,
    updatedThrough: cutoff,
  });
  for (const row of legacyRows) {
    if (row.id === keepKey) continue;
    const parsed = decode<ApplicationSessionDeleteReceipt>(row);
    if (parsed?.status === "settled" && parsed.updatedAt <= cutoff) await tx.remove(row.id, row.revision);
  }
}

type CleanupWaitingState = "in_flight" | "uncertain";

function cleanupWaitingError(
  state: CleanupWaitingState,
): HarnessError & { readonly cleanupWaiting: CleanupWaitingState } {
  return Object.assign(new HarnessError("conflict", 409), { cleanupWaiting: state });
}

type PreparedDeletion =
  | { readonly action: "already_confirmed" }
  | { readonly action: "waiting_active" }
  | { readonly action: "waiting_uncertain" }
  | {
      readonly action: "dispatch" | "verify_then_dispatch";
      readonly runtime: HarnessRuntime;
      readonly engine: ApplicationToolEngine;
      readonly bindingId: string;
      readonly lease: string;
    };

async function claimPendingReceiptTakeover(
  tx: HarnessMetadataTransaction,
  receiptKey: string,
  existing: ApplicationSessionDeleteReceipt,
  engine: ApplicationToolEngine,
  lease: string,
  leaseUntil: number,
  timestamp: number,
): Promise<"already_confirmed" | "waiting_active" | "waiting_uncertain" | "dispatch" | "verify_then_dispatch"> {
  if (existing.status === "confirmed" || existing.status === "settled") return "already_confirmed";
  const stillActive =
    existing.dispatchState === "in_flight" &&
    !!existing.activeLease &&
    existing.activeLease !== lease &&
    typeof existing.leaseUntil === "number" &&
    existing.leaseUntil > timestamp;
  if (stillActive) return "waiting_active";

  const canVerify = typeof engine.verifySessionAbsent === "function";
  const canReplay = engine.idempotentForget === true;
  if (!canVerify && !canReplay) {
    // Commit the uncertain state cleanly before signaling the caller so neither SQLite nor MySQL rolls it back.
    if (existing.dispatchState !== "uncertain" || existing.activeLease) {
      await saveReceipt(tx, receiptKey, existing.owner, {
        ...existing,
        dispatchState: "uncertain",
        activeLease: undefined,
        leaseUntil: undefined,
        updatedAt: timestamp,
      });
    }
    return "waiting_uncertain";
  }

  await saveReceipt(tx, receiptKey, existing.owner, {
    ...existing,
    dispatchState: "in_flight",
    activeLease: lease,
    leaseUntil,
    attempts: (existing.attempts ?? 1) + 1,
    updatedAt: timestamp,
  });
  return canVerify ? "verify_then_dispatch" : "dispatch";
}

async function prepareFromExistingReceipt(
  params: ForgetApplicationSessionParams,
  cleanupId: string,
  expectedBindingId: string | undefined,
  existingReceipt: ApplicationSessionDeleteReceipt,
  lease: string,
  leaseUntil: number,
  now: () => number,
): Promise<PreparedDeletion> {
  const { metadata, owner, sessionId, explicitRuntimeId, purpose } = params;
  assertReceiptMatches(existingReceipt, {
    owner,
    cleanupId,
    sessionId,
    purpose,
    bindingId: expectedBindingId,
    explicitRuntimeId,
  });
  // Already confirmed/settled operations require no provider access; finish local queue settlement even if runtime was disabled.
  if (existingReceipt.status === "confirmed" || existingReceipt.status === "settled") {
    return { action: "already_confirmed" };
  }
  const runtime = await params.requireRuntime(existingReceipt.runtimeId);
  if (runtime.profileId !== existingReceipt.profileId) throw new HarnessError("conflict", 409);
  const engine = params.resolveEngine(runtime);
  if (!engine || typeof engine.forget !== "function") throw new HarnessError("capabilityUnavailable", 409);

  const receiptKey = appSessionDeleteReceiptKey(owner, cleanupId);
  const action = await metadata.transaction(async (tx) => {
    const current = decode<ApplicationSessionDeleteReceipt>(await tx.get(receiptKey));
    if (!current) throw new HarnessError("notFound", 404);
    assertReceiptMatches(current, {
      owner,
      cleanupId,
      sessionId,
      purpose,
      bindingId: expectedBindingId,
      explicitRuntimeId,
      runtimeId: runtime.id,
      profileId: runtime.profileId,
    });
    return claimPendingReceiptTakeover(tx, receiptKey, current, engine, lease, leaseUntil, now());
  });
  if (action === "already_confirmed") return { action: "already_confirmed" };
  if (action === "waiting_active" || action === "waiting_uncertain") return { action };
  return { action, runtime, engine, bindingId: existingReceipt.bindingId, lease };
}

async function confirmFromDeletedBindingProof(
  params: ForgetApplicationSessionParams,
  cleanupId: string | undefined,
  expectedBindingId: string,
  now: () => number,
): Promise<boolean> {
  const { metadata, owner, sessionId, explicitRuntimeId, purpose } = params;
  const proof = await readDeletedBindingProof(metadata, owner, expectedBindingId);
  if (
    !matchesDeletedBindingProof(proof, { owner, sessionId, purpose, bindingId: expectedBindingId, explicitRuntimeId })
  ) {
    return false;
  }
  if (cleanupId) {
    const timestamp = now();
    await metadata.transaction(async (tx) => {
      const receiptKey = appSessionDeleteReceiptKey(owner, cleanupId);
      const existing = decode<ApplicationSessionDeleteReceipt>(await tx.get(receiptKey));
      if (existing?.status === "settled") return;
      await saveReceipt(tx, receiptKey, owner, {
        cleanupId,
        owner,
        sessionId,
        runtimeId: proof!.runtimeId,
        profileId: proof!.profileId,
        purpose,
        bindingId: expectedBindingId,
        status: "confirmed",
        updatedAt: timestamp,
      });
    });
  }
  return true;
}

async function resolveDeletionTarget(
  params: ForgetApplicationSessionParams,
  cleanupId: string | undefined,
  expectedBindingId: string | undefined,
): Promise<{ runtime: HarnessRuntime; engine: ApplicationToolEngine }> {
  const { metadata, owner, sessionId, explicitRuntimeId, purpose, options } = params;
  const bindingRow = await metadata.read(appSessionKey(owner, sessionId));
  const binding = decode<ApplicationSessionBinding>(bindingRow);
  let targetId: string;
  if (binding && binding.owner === owner && binding.sessionId === sessionId && binding.runtimeId) {
    if (options?.bindingId !== undefined && !expectedBindingId) {
      throw Object.assign(new HarnessError("conflict", 409), { cleanupOwnershipUnverified: true });
    }
    if (explicitRuntimeId && binding.runtimeId !== explicitRuntimeId) throw new HarnessError("conflict", 409);
    if (!matchesApplicationSessionPurpose(binding, purpose)) throw new HarnessError("conflict", 409);
    if (expectedBindingId && binding.bindingId !== expectedBindingId) throw new HarnessError("conflict", 409);
    if (binding.deletingBy && (!cleanupId || binding.deletingBy !== cleanupId)) throw new HarnessError("conflict", 409);
    targetId = binding.runtimeId;
  } else if (options?.allowLegacyBackfill && explicitRuntimeId && !expectedBindingId) {
    const candidate = await params.requireRuntime(explicitRuntimeId);
    if (!params.isLegacyProfile(candidate.profileId)) throw new HarnessError("notFound", 404);
    targetId = candidate.id;
  } else {
    throw new HarnessError("notFound", 404);
  }

  const runtime = await params.requireRuntime(targetId);
  const engine = params.resolveEngine(runtime);
  if (!engine || typeof engine.forget !== "function") throw new HarnessError("capabilityUnavailable", 409);
  return { runtime, engine };
}

async function prepareDeletion(
  params: ForgetApplicationSessionParams,
  cleanupId: string | undefined,
  lease: string,
  leaseUntil: number,
  now: () => number,
): Promise<PreparedDeletion> {
  const { metadata, owner, sessionId, explicitRuntimeId, purpose, scopeName, options } = params;
  const expectedBindingId = options?.bindingId?.trim() || undefined;

  if (cleanupId) {
    const existingReceipt = await readApplicationSessionDeleteReceipt(metadata, owner, cleanupId);
    if (existingReceipt) {
      return prepareFromExistingReceipt(params, cleanupId, expectedBindingId, existingReceipt, lease, leaseUntil, now);
    }
  }

  // If this exact binding generation was already deleted by an earlier operation, confirm locally with zero provider calls.
  if (expectedBindingId && (await confirmFromDeletedBindingProof(params, cleanupId, expectedBindingId, now))) {
    return { action: "already_confirmed" };
  }

  const { runtime, engine } = await resolveDeletionTarget(params, cleanupId, expectedBindingId);

  const prepared = await metadata.transaction(async (tx) => {
    const timestamp = now();
    if (cleanupId) {
      const receiptKey = appSessionDeleteReceiptKey(owner, cleanupId);
      const racedReceipt = decode<ApplicationSessionDeleteReceipt>(await tx.get(receiptKey));
      if (racedReceipt) {
        assertReceiptMatches(racedReceipt, {
          owner,
          cleanupId,
          sessionId,
          purpose,
          bindingId: expectedBindingId,
          explicitRuntimeId,
          runtimeId: runtime.id,
          profileId: runtime.profileId,
        });
        const action = await claimPendingReceiptTakeover(
          tx,
          receiptKey,
          racedReceipt,
          engine,
          lease,
          leaseUntil,
          timestamp,
        );
        return { action, bindingId: racedReceipt.bindingId };
      }
    }

    if (expectedBindingId) {
      const proof = decode<ApplicationSessionDeleteReceipt>(
        await tx.get(appSessionDeletedBindingKey(owner, expectedBindingId)),
      );
      if (
        matchesDeletedBindingProof(proof, {
          owner,
          sessionId,
          purpose,
          bindingId: expectedBindingId,
          explicitRuntimeId,
        })
      ) {
        if (cleanupId) {
          await saveReceipt(tx, appSessionDeleteReceiptKey(owner, cleanupId), owner, {
            cleanupId,
            owner,
            sessionId,
            runtimeId: proof!.runtimeId,
            profileId: proof!.profileId,
            purpose,
            bindingId: expectedBindingId,
            status: "confirmed",
            updatedAt: timestamp,
          });
        }
        return { action: "already_confirmed" as const, bindingId: expectedBindingId };
      }
    }

    const sessionKey = appSessionKey(owner, sessionId);
    const current = decode<ApplicationSessionBinding>(await tx.get(sessionKey));
    let bindingId: string;
    if (current) {
      if (options?.bindingId !== undefined && !expectedBindingId) {
        throw Object.assign(new HarnessError("conflict", 409), { cleanupOwnershipUnverified: true });
      }
      if (
        current.owner !== owner ||
        current.sessionId !== sessionId ||
        current.runtimeId !== runtime.id ||
        current.profileId !== runtime.profileId ||
        !matchesApplicationSessionPurpose(current, purpose) ||
        (expectedBindingId && current.bindingId !== expectedBindingId)
      ) {
        throw new HarnessError("conflict", 409);
      }
      if (current.deletingBy && (!cleanupId || current.deletingBy !== cleanupId)) {
        throw new HarnessError("conflict", 409);
      }
      bindingId = current.bindingId ?? randomUUID();
      if (cleanupId || !current.bindingId || current.purpose !== purpose) {
        await save(tx, sessionKey, "app-session", owner, {
          owner,
          sessionId,
          runtimeId: runtime.id,
          profileId: runtime.profileId,
          purpose,
          ...(scopeName ? { scope: scopeName } : {}),
          bindingId,
          ...(cleanupId ? { deletingBy: cleanupId } : {}),
          updatedAt: timestamp,
        });
      }
    } else if (options?.allowLegacyBackfill && params.isLegacyProfile(runtime.profileId) && !expectedBindingId) {
      bindingId = randomUUID();
      await save(tx, sessionKey, "app-session", owner, {
        owner,
        sessionId,
        runtimeId: runtime.id,
        profileId: runtime.profileId,
        purpose,
        ...(scopeName ? { scope: scopeName } : {}),
        bindingId,
        ...(cleanupId ? { deletingBy: cleanupId } : {}),
        updatedAt: timestamp,
      });
    } else {
      throw new HarnessError("notFound", 404);
    }

    if (cleanupId) {
      const receiptKey = appSessionDeleteReceiptKey(owner, cleanupId);
      const pendingReceipt: ApplicationSessionDeleteReceipt = {
        cleanupId,
        owner,
        sessionId,
        runtimeId: runtime.id,
        profileId: runtime.profileId,
        purpose,
        bindingId,
        status: "pending",
        dispatchState: "in_flight",
        activeLease: lease,
        leaseUntil,
        attempts: 1,
        updatedAt: timestamp,
      };
      await saveReceipt(tx, receiptKey, owner, pendingReceipt);
    }

    return { action: "dispatch" as const, bindingId };
  });

  if (prepared.action === "already_confirmed") return { action: "already_confirmed" };
  if (prepared.action === "waiting_active" || prepared.action === "waiting_uncertain") {
    return { action: prepared.action };
  }
  return { action: prepared.action, runtime, engine, bindingId: prepared.bindingId, lease };
}

async function markReceiptUncertain(
  metadata: HarnessMetadata,
  owner: string,
  cleanupId: string,
  lease: string,
  timestamp: number,
) {
  const receiptKey = appSessionDeleteReceiptKey(owner, cleanupId);
  await metadata.transaction(async (tx) => {
    const existing = decode<ApplicationSessionDeleteReceipt>(await tx.get(receiptKey));
    if (!existing || existing.status !== "pending" || existing.activeLease !== lease) return;
    await saveReceipt(tx, receiptKey, owner, {
      ...existing,
      dispatchState: "uncertain",
      activeLease: undefined,
      leaseUntil: undefined,
      updatedAt: timestamp,
    });
  });
}

/**
 * Coordinates durable application session deletion across provider execution and metadata storage:
 * verifies ownership and capabilities, fences concurrent attempts via lease state, checks provider status/idempotency
 * on takeover, and atomically confirms the receipt while removing only the matching binding generation.
 */
export async function forgetApplicationSession(params: ForgetApplicationSessionParams): Promise<void> {
  if (isEphemeralApplicationSessionId(params.sessionId)) return;
  await params.verifyPrincipal();
  const cleanupId = params.options?.cleanupId?.trim() || undefined;
  const now = params.now ?? Date.now;
  const lease = params.options?.lease?.trim() || randomUUID();
  const leaseUntil = params.options?.leaseUntil ?? now() + DEFAULT_CLEANUP_LEASE_MS;
  const prepared = await prepareDeletion(params, cleanupId, lease, leaseUntil, now);
  if (prepared.action === "already_confirmed") return;
  if (prepared.action === "waiting_active") throw cleanupWaitingError("in_flight");
  if (prepared.action === "waiting_uncertain") throw cleanupWaitingError("uncertain");

  try {
    if (prepared.action === "verify_then_dispatch") {
      const state = await prepared.engine.verifySessionAbsent!(params.sessionId, cleanupId ? { cleanupId } : undefined);
      if (state === "present") {
        if (prepared.engine.idempotentForget !== true) throw cleanupWaitingError("uncertain");
        await prepared.engine.forget!(params.sessionId, cleanupId ? { cleanupId } : undefined);
      }
    } else {
      await prepared.engine.forget!(params.sessionId, cleanupId ? { cleanupId } : undefined);
    }
  } catch (error) {
    if (cleanupId)
      await markReceiptUncertain(params.metadata, params.owner, cleanupId, prepared.lease, now()).catch(
        recover("harness/session-cleanup#606"),
      );
    throw error;
  }

  const { metadata, owner, sessionId, purpose } = params;
  const timestamp = now();
  await metadata.transaction(async (tx) => {
    const sessionKey = appSessionKey(owner, sessionId);
    const existingRow = await tx.get(sessionKey);
    const existing = decode<ApplicationSessionBinding>(existingRow);
    if (
      existingRow &&
      existing &&
      existing.owner === owner &&
      existing.sessionId === sessionId &&
      existing.bindingId === prepared.bindingId &&
      (!cleanupId || !existing.deletingBy || existing.deletingBy === cleanupId)
    ) {
      await tx.remove(sessionKey, existingRow.revision);
    }

    const deletedBindingKey = appSessionDeletedBindingKey(owner, prepared.bindingId);
    await saveReceipt(tx, deletedBindingKey, owner, {
      cleanupId: cleanupId ?? `binding:${prepared.bindingId}`,
      owner,
      sessionId,
      runtimeId: prepared.runtime.id,
      profileId: prepared.runtime.profileId,
      purpose,
      bindingId: prepared.bindingId,
      status: "settled",
      updatedAt: timestamp,
    });

    if (cleanupId) {
      const receiptKey = appSessionDeleteReceiptKey(owner, cleanupId);
      const currentReceipt = decode<ApplicationSessionDeleteReceipt>(await tx.get(receiptKey));
      if (currentReceipt?.status !== "settled") {
        const confirmedReceipt: ApplicationSessionDeleteReceipt = {
          cleanupId,
          owner,
          sessionId,
          runtimeId: prepared.runtime.id,
          profileId: prepared.runtime.profileId,
          purpose,
          bindingId: prepared.bindingId,
          status: "confirmed",
          updatedAt: timestamp,
        };
        await saveReceipt(tx, receiptKey, owner, confirmedReceipt);
      }
      await pruneSettledReceipts(tx, owner, receiptKey, timestamp);
    } else {
      await pruneSettledReceipts(tx, owner, deletedBindingKey, timestamp);
    }
  });
}

/**
 * Verifies whether a durable deletion receipt for this exact (owner, cleanupId, sessionId, runtimeId, purpose[, bindingId])
 * already exists and has reached confirmed/settled status without touching any external provider.
 */
export async function inspectApplicationSessionDeleteReceipt(
  params: AcknowledgeApplicationSessionDeletionParams,
): Promise<ApplicationSessionDeleteReceiptStatus> {
  if (isEphemeralApplicationSessionId(params.sessionId) || !params.cleanupId.trim()) return "missing";
  await params.verifyPrincipal();
  const cleanupId = params.cleanupId.trim();
  const expectedBindingId = params.bindingId?.trim() || undefined;
  const receipt = await readApplicationSessionDeleteReceipt(params.metadata, params.owner, cleanupId);
  if (!receipt) {
    if (expectedBindingId) {
      const proof = await readDeletedBindingProof(params.metadata, params.owner, expectedBindingId);
      if (
        matchesDeletedBindingProof(proof, {
          owner: params.owner,
          sessionId: params.sessionId,
          purpose: params.purpose,
          bindingId: expectedBindingId,
          explicitRuntimeId: params.explicitRuntimeId,
        })
      ) {
        return "confirmed";
      }
    }
    return "missing";
  }
  if (
    receipt.owner !== params.owner ||
    receipt.cleanupId !== cleanupId ||
    receipt.sessionId !== params.sessionId ||
    receipt.purpose !== params.purpose ||
    (expectedBindingId && receipt.bindingId !== expectedBindingId) ||
    (params.explicitRuntimeId && receipt.runtimeId !== params.explicitRuntimeId)
  ) {
    return "conflict";
  }
  return receipt.status;
}

/**
 * Transitions a confirmed deletion receipt to settled once the caller's queue has durably removed the cleanup row,
 * making it eligible for bounded garbage collection after the retention window.
 */
export async function acknowledgeApplicationSessionDeletion(
  params: AcknowledgeApplicationSessionDeletionParams,
): Promise<void> {
  if (isEphemeralApplicationSessionId(params.sessionId) || !params.cleanupId.trim()) return;
  await params.verifyPrincipal();
  const cleanupId = params.cleanupId.trim();
  const timestamp = (params.now ?? Date.now)();
  const receiptKey = appSessionDeleteReceiptKey(params.owner, cleanupId);
  await params.metadata.transaction(async (tx) => {
    const existing = decode<ApplicationSessionDeleteReceipt>(await tx.get(receiptKey));
    if (!existing) return;
    assertReceiptMatches(existing, {
      owner: params.owner,
      cleanupId,
      sessionId: params.sessionId,
      purpose: params.purpose,
      explicitRuntimeId: params.explicitRuntimeId,
    });
    if (existing.status === "pending") return;
    if (existing.status === "confirmed") {
      await saveReceipt(tx, receiptKey, params.owner, {
        ...existing,
        status: "settled",
        updatedAt: timestamp,
      });
    }
    await pruneSettledReceipts(tx, params.owner, receiptKey, timestamp);
  });
}
