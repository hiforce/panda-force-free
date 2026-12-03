export interface CredentialBinding {
  connectionId: string;
  connectorId: string;
  ownerId: string;
}
/** Providers return exclusively owned buffers; the cipher erases them after use. */
export interface CredentialKey {
  id: string;
  bytes: Buffer;
}
export interface CredentialKeyProvider {
  load(): Promise<CredentialKey>;
}
export interface SecretEnvelope {
  version: 1;
  keyId: string;
  nonce: string;
  tag: string;
  ciphertext: string;
}
export interface CredentialEncryption {
  seal(binding: CredentialBinding, credential: Record<string, unknown>): Promise<SecretEnvelope>;
  open(binding: CredentialBinding, envelope: SecretEnvelope): Promise<Record<string, unknown>>;
}
