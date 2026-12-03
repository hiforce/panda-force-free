import { CredentialError } from "../../security/crypto/errors.js";
import type { CredentialBinding, CredentialLease, CredentialMetadata, SecretEnvelope } from "./ports.js";

export interface CredentialRow extends CredentialBinding {
  revision: number;
  updatedAt: number;
  envelope: string;
  leaseOwner: string | null;
  leaseFence: number;
  leaseUntil: number;
  refreshDispatched: number;
}

export function credentialForBinding(row: CredentialRow | null, binding: CredentialBinding) {
  if (row && (row.connectorId !== binding.connectorId || row.ownerId !== binding.ownerId))
    throw new CredentialError("credentialMissing");
  return row;
}

export function credentialValue(
  row: CredentialRow | null,
  now: () => number,
): { metadata: CredentialMetadata; envelope: SecretEnvelope } {
  if (!row) throw new CredentialError("credentialMissing");
  try {
    return {
      metadata: {
        revision: row.revision,
        updatedAt: row.updatedAt,
        refreshState: row.refreshDispatched ? (row.leaseUntil > now() ? "pending" : "uncertain") : "ready",
      },
      envelope: JSON.parse(row.envelope),
    };
  } catch {
    throw new CredentialError("unreadableCredential");
  }
}

export function assertCredentialReplacement(
  row: CredentialRow | null,
  expected: number,
  lease: CredentialLease | undefined,
  now: number,
) {
  if (
    (row?.revision || 0) !== expected ||
    (lease && (!row || row.leaseOwner !== lease.owner || row.leaseFence !== lease.fence || row.leaseUntil <= now))
  )
    throw new CredentialError("credentialConflict");
}

export function assertCredentialRevision(row: CredentialRow | null, revision: number): asserts row is CredentialRow {
  if (!row) throw new CredentialError("credentialMissing");
  if (row.revision !== revision) throw new CredentialError("credentialConflict");
}

export function assertRefreshAvailable(
  row: CredentialRow | null,
  revision: number,
  now: number,
): asserts row is CredentialRow {
  assertCredentialRevision(row, revision);
  if (row.leaseUntil > now) throw new CredentialError("refreshBusy");
  if (row.refreshDispatched) throw new CredentialError("refreshFailed");
}
