import type { AwaitableStore } from "../../shared/async-store.js";
import { StorageEvaluation, type StorageMode, type StorageValue } from "../../shared/storage/session.js";
import { ConnectionError } from "./errors.js";
import type { ConnectionPersistence } from "./persistence.js";
import type { ConnectionRecords } from "./record-port.js";
import type { ConnectionRegistry } from "./registry.js";
import { connectionId, connectionText, connectionVersion, connectionUrl } from "./validation.js";

function updateFields(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ConnectionError("invalidInput");
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some((key) => !["version", "enabled", "name", "publicUrl"].includes(key)) ||
    typeof input.enabled !== "boolean"
  )
    throw new ConnectionError("invalidInput");
  return { input, enabled: input.enabled };
}

function requireVersion(version: number, expected: number) {
  if (version !== expected) throw new ConnectionError("conflict", 409);
}

export class ConnectionService<M extends StorageMode = "sync"> {
  private readonly reads: StorageEvaluation<M>;

  constructor(
    private store: AwaitableStore<ConnectionRecords>,
    private connectors: ConnectionRegistry,
    private requireProject: (id: string) => unknown,
    mode: M = "sync" as M,
    private transaction?: ConnectionPersistence["transaction"],
  ) {
    if ((mode === "async") !== Boolean(transaction))
      throw new Error("Asynchronous connection mutations require a native transaction");
    this.reads = new StorageEvaluation(mode, "publication connection");
  }

  private write<T>(work: () => StorageValue<T>): StorageValue<T> {
    return this.transaction ? this.transaction(work) : work();
  }

  roots() {
    return this.connectors.roots();
  }

  list(ownerId: string, projectId: string) {
    return this.reads.run(() =>
      this.reads.step(this.requireProject(connectionId(projectId)), () => this.store.list(ownerId, projectId)),
    );
  }

  owned(ownerId: string, id: string) {
    return this.reads.run(() =>
      this.reads.step(this.store.get(connectionId(id)), (stored) => {
        if (stored.ownerId !== ownerId) throw new ConnectionError("notFound", 404);
        return this.reads.step(this.requireProject(stored.connection.projectId), () => {
          const connector = this.connectors.get(stored.connection.connector);
          if (connector.target(stored.connection) !== stored.targetPath)
            throw new ConnectionError("targetChanged", 409);
          return {
            ...stored,
            capabilities: {
              localDestination: connector.localDestination === true,
              remoteRecovery: connector.remoteRecovery === true,
            },
          };
        });
      }),
    );
  }

  async create(ownerId: string, value: unknown) {
    const input = this.connectors.parse(value);
    return this.reads.step(
      this.reads.step(this.requireProject(input.projectId), () => this.store.existing(ownerId, input)),
      async (previous) => {
        if (previous) return previous;
        const connector = this.connectors.get(input.connector),
          path = connector.target(input);
        await connector.inspect(ownerId, input);
        const save = () => this.store.create(ownerId, input, path);
        return this.write(() =>
          this.reads.step(this.requireProject(input.projectId), () =>
            this.transaction && connector.transactionalInspection === true
              ? connector.inspect(ownerId, input).then(save)
              : save(),
          ),
        );
      },
    );
  }

  assertReady(ownerId: string, id: string) {
    return this.reads.run(() =>
      this.reads.step(this.owned(ownerId, id), ({ connection }) =>
        this.connectors.get(connection.connector).ready(connection),
      ),
    );
  }

  update(ownerId: string, id: string, value: unknown) {
    return this.reads.run(() =>
      this.reads.step(this.owned(ownerId, id), () => {
        const { input, enabled } = updateFields(value);
        const save = () =>
          this.store.update(ownerId, id, connectionVersion(input.version), {
            name: connectionText(input.name, 120),
            publicUrl: connectionUrl(input.publicUrl),
            enabled,
          });
        return this.transaction ? this.transaction(() => this.reads.step(this.owned(ownerId, id), save)) : save();
      }),
    );
  }

  async test(ownerId: string, id: string, version: number) {
    const result = await this.reads.step(this.owned(ownerId, id), ({ connection }) => {
      requireVersion(connection.version, connectionVersion(version));
      const connector = this.connectors.get(connection.connector);
      if (!this.transaction || connector.transactionalInspection !== true) return connector.test(ownerId, connection);
      return this.transaction(async () => {
        const current = (await this.owned(ownerId, id)).connection;
        requireVersion(current.version, version);
        return connector.test(ownerId, current);
      });
    });
    return this.write(() =>
      this.reads.step(this.owned(ownerId, id), (stored) => {
        requireVersion(stored.connection.version, version);
        return this.reads.step(this.store.completeTest(ownerId, id, version), (connection) => ({
          ...result,
          connection,
        }));
      }),
    );
  }
}
