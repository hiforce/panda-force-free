import type { CredentialBinding, SecretEnvelope } from "../../security/crypto/contracts.js";
export type {
  CredentialBinding,
  CredentialEncryption,
  CredentialKey,
  CredentialKeyProvider,
  SecretEnvelope,
} from "../../security/crypto/contracts.js";

export interface CredentialMetadata {
  revision: number;
  updatedAt: number;
  refreshState: "ready" | "pending" | "uncertain";
}
export interface CredentialLease {
  owner: string;
  fence: number;
  expiresAt: number;
}
export interface CredentialStore {
  count(): number;
  get(binding: CredentialBinding): { metadata: CredentialMetadata; envelope: SecretEnvelope };
  put(
    binding: CredentialBinding,
    expected: number,
    envelope: SecretEnvelope,
    lease?: CredentialLease,
  ): CredentialMetadata;
  acquire(binding: CredentialBinding, revision: number, ttlMs?: number): CredentialLease;
  dispatch(binding: CredentialBinding, lease: CredentialLease): void;
  release(binding: CredentialBinding, lease: CredentialLease): void;
  remove(binding: CredentialBinding, revision: number): void;
}
