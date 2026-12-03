import type { PublicationConnection } from "../../shared/connections/contracts.js";
import type { AwaitablePublicationStore } from "./async-ports.js";
import type { CredentialBinding, CredentialEncryption, CredentialStore, SecretEnvelope } from "./credentials/ports.js";
import { ConnectionError } from "./errors.js";
import type { OwnedConnection } from "./record-port.js";
import type { ConnectionRegistry } from "./registry.js";
import { connectionVersion } from "./validation.js";

interface CredentialWrite {
  binding: CredentialBinding;
  version: number;
  priorRevision: number;
  envelope: SecretEnvelope;
}

interface ConnectionCredentialPorts {
  owned(owner: string, id: string): OwnedConnection | Promise<OwnedConnection>;
  load: AwaitablePublicationStore<Pick<CredentialStore, "get">>["get"];
  commit(input: CredentialWrite): PublicationConnection | Promise<PublicationConnection>;
}

/** Prepare encryption before the native transaction and revalidate authority after decryption. */
export class ConnectionSecretService {
  constructor(
    private connections: ConnectionCredentialPorts,
    private registry: ConnectionRegistry,
    private cipher: CredentialEncryption,
  ) {}

  async write(owner: string, id: string, value: unknown) {
    const { connection } = await this.connections.owned(owner, id);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConnectionError("invalidInput");
    const input = value as Record<string, unknown>;
    if (Object.keys(input).some((key) => !["version", "credential"].includes(key)))
      throw new ConnectionError("invalidInput");
    const version = connectionVersion(input.version);
    if (connection.version !== version) throw new ConnectionError("conflict", 409);
    const credential = this.registry.get(connection.connector).credential(input.credential);
    const binding = { ownerId: owner, connectorId: connection.connector, connectionId: id };
    const envelope = await this.cipher.seal(binding, credential);
    return this.connections.commit({ binding, version, priorRevision: connection.credentialRevision || 0, envelope });
  }

  async read(owner: string, connection: PublicationConnection) {
    const { connection: current } = await this.connections.owned(owner, connection.id);
    if (current.connector !== connection.connector) throw new ConnectionError("targetChanged", 409);
    const binding = { ownerId: owner, connectorId: current.connector, connectionId: current.id };
    const saved = await this.connections.load(binding);
    if (saved.metadata.revision !== current.credentialRevision) throw new ConnectionError("credentialConflict", 409);
    const plain = await this.cipher.open(binding, saved.envelope);
    const { connection: after } = await this.connections.owned(owner, connection.id);
    if (after.version !== current.version || after.credentialRevision !== saved.metadata.revision)
      throw new ConnectionError("credentialConflict", 409);
    return plain;
  }
}
