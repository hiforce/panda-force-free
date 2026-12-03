import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AccountApplication } from "../../src/server/connections/accounts/ports.js";
import { SocialAccountRepository } from "../../src/server/connections/accounts/repository.js";
import { XOAuthProvider } from "../../src/server/connections/adapters/x/oauth.js";
import { CredentialRepository } from "../../src/server/connections/credentials/repository.js";
import { createDocumentScopedPublicationPersistence } from "../../src/server/application/database/runtime-stores.js";
import { createMySQLExtensionStores } from "../../src/server/application/database/extension-stores.js";
import { createMySQLDocumentStorage } from "../../src/server/documents/mysql-storage.js";
import { mysqlDocumentsModule } from "../../src/server/database/modules/documents.js";
import { mysqlPublishingModule } from "../../src/server/database/modules/publishing.js";
import { mysqlProjectsModule } from "../../src/server/database/modules/projects.js";
import { MySQLProjectCatalog } from "../../src/server/projects/mysql-catalog.js";
import {
  createApplicationMySQLConnections,
  createApplicationSQLiteConnections,
} from "../../src/server/application/publication-connections.js";
import { mysqlConnectionKey } from "../../src/server/connections/integration/mysql-key-provider.js";
import { OAuthAttempts } from "../../src/server/connections/oauth/attempts.js";
import { ConnectionRepository } from "../../src/server/connections/repository.js";
import { migrateConnectionSnapshot } from "../../src/server/connections/storage/mysql-migration.js";
import { mysqlConnectionsModule } from "../../src/server/database/modules/connections.js";
import { mysqlDeliveryModule } from "../../src/server/database/modules/delivery.js";
import { mysqlDataMigrationModule } from "../../src/server/database/modules/migrations.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { MySQLSession } from "../../src/server/database/mysql-session.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { digest } from "../../src/server/delivery/digest.js";
import { createMySQLSitePublicationFeature } from "../../src/server/delivery/integration/mysql-feature.js";
import { createMySQLPublicationPersistence } from "../../src/server/application/database/publication-persistence.js";
import { mysqlSocialAccounts } from "../../src/server/delivery/integration/mysql-social-accounts.js";
import { createMySQLSocialPublicationFeature } from "../../src/server/delivery/integration/mysql-social-feature.js";
import { PublicationRepository } from "../../src/server/delivery/repository.js";
import { migrateDeliverySnapshot } from "../../src/server/delivery/storage/mysql-migration.js";
import { MySQLPublicationSnapshots } from "../../src/server/delivery/storage/mysql-snapshots.js";
import { WorkflowRepository } from "../../src/server/delivery/storage/workflows.js";
import { RemoteOperationError } from "../../src/server/delivery/workflows/errors.js";
import { MySQLPublicationWorker } from "../../src/server/delivery/worker.js";
import { MySQLWorkflowWorker } from "../../src/server/delivery/workflows/mysql-worker.js";
import { mysqlWorkflowEffects } from "../../src/server/delivery/workflows/mysql-effects.js";
import { isolatedMySQLDatabase, settlesBefore, whileHolding } from "../support/mysql-database.js";

const guarded = test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE);
async function fixture(options: { max?: number } = {}) {
  const database = await isolatedMySQLDatabase("delivery", options),
    root = await mkdtemp(join(tmpdir(), "publication-mysql-"));
  try {
    const registry = new DatabaseRegistry()
        .register(mysqlDataMigrationModule)
        .register(mysqlConnectionsModule)
        .register(mysqlDeliveryModule)
        .register(mysqlDocumentsModule)
        .register(mysqlPublishingModule),
      schema = new MySQLSchemaConnection(database.sql);
    await registry.upgrade(schema);
    expect(await registry.inspect(schema)).toEqual([]);
    return {
      ...database,
      root,
      async dispose() {
        await database.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    await database.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

guarded(
  "MySQL credential writes and reads recheck project access without exposing or partially saving the secret",
  async () => {
    const f = await fixture();
    try {
      const storage = createMySQLPublicationPersistence(f.sql).connections;
      const owner = "fixture-owner";
      const projectId = randomUUID();
      let accesses = 0;
      let denyOn = 0;
      const feature = await createApplicationMySQLConnections({
        storage,
        stateRoot: f.root,
        sourceRoots: () => [],
        requireProject: async (id) => {
          expect(id).toBe(projectId);
          if (++accesses === denyOn) throw new Error("project access changed");
        },
        env: {},
      });
      const connection = await feature.connections.create(owner, {
        id: randomUUID(),
        projectId,
        name: "Disposable SFTP",
        connector: "sftp-site",
        host: "example.test",
        port: 22,
        username: "publisher",
        hostKey: "SHA256:" + Buffer.alloc(32, 1).toString("base64").replace(/=$/, ""),
        directory: "/website",
        publicUrl: "https://example.com/",
      });
      const update = { version: connection.version, credential: { method: "password", password: "fixture-password" } };
      accesses = 0;
      denyOn = 2;
      await expect(feature.credentials.write(owner, connection.id, update)).rejects.toThrow("project access changed");
      expect(await storage.secrets.count()).toBe(0);
      expect((await storage.records.get(connection.id)).connection.version).toBe(connection.version);
      denyOn = 0;
      const ready = await feature.credentials.write(owner, connection.id, update);
      expect(await storage.secrets.count()).toBe(1);

      accesses = 0;
      denyOn = 2;
      await expect(feature.credentials.read(owner, ready)).rejects.toThrow("project access changed");
      denyOn = 0;
      await expect(feature.credentials.read("other", ready)).rejects.toThrow("notFound");
      expect(await feature.credentials.read(owner, ready)).toEqual(update.credential);
    } finally {
      await f.dispose();
    }
  },
  45000,
);

guarded(
  "MySQL social-account project checks reuse the reserved write connection",
  async () => {
    const f = await fixture({ max: 1 });
    try {
      await new DatabaseRegistry().register(mysqlProjectsModule).upgrade(new MySQLSchemaConnection(f.sql));
      const projects = new MySQLProjectCatalog(f.sql);
      const created = await projects.save({ code: "fixture", name: "Fixture project", description: "" }, 0);
      const projectId = created.projects[0]!.id;
      const documents = createMySQLDocumentStorage(f.sql);
      const extensions = createMySQLExtensionStores(f.sql, {
        documentTransaction: (work) => documents.session.transactionConnection(work),
      });
      const scoped = createDocumentScopedPublicationPersistence(f.sql, documents.session, extensions.publishing);
      let denyLocked = true;
      const { accounts } = await createApplicationMySQLConnections({
        storage: scoped.connections,
        stateRoot: f.root,
        sourceRoots: () => [],
        requireProject: (id) =>
          documents.session.readConnection(async (reader) => {
            await projects.project(id, reader);
            if (reader && denyLocked) throw new Error("Project access changed under lock");
          }),
        env: {},
      });
      const owner = "fixture-owner";
      const input = {
        id: randomUUID(),
        projectId,
        name: "X fixture",
        provider: "x",
        application: {
          clientId: "fixture-client",
          callbackUrl: "https://example.com/api/publication-accounts/x/callback",
        },
      };
      await expect(accounts.create(owner, input)).rejects.toThrow("Project access changed under lock");
      expect(await scoped.connections.accounts.encryptedCount()).toBe(0);

      denyLocked = false;
      const account = await accounts.create(owner, input);
      denyLocked = true;
      await expect(
        accounts.update(owner, account.id, { version: account.version, name: "Changed", enabled: false }),
      ).rejects.toThrow("Project access changed under lock");
      expect(await accounts.detail(owner, account.id)).toEqual(account);
      expect(await scoped.connections.secrets.count()).toBe(0);
    } finally {
      await f.dispose();
    }
  },
  30000,
);

guarded(
  "MySQL local-site test rechecks the connection version after taking the write lock",
  async () => {
    const f = await fixture();
    try {
      const storage = createMySQLPublicationPersistence(f.sql).connections;
      const owner = "fixture-owner";
      const projectId = randomUUID();
      let race: (() => Promise<unknown>) | undefined;
      const feature = await createApplicationMySQLConnections({
        storage,
        stateRoot: f.root,
        sourceRoots: () => [],
        requireProject: async (id) => {
          expect(id).toBe(projectId);
          const pending = race;
          race = undefined;
          await pending?.();
        },
        env: {},
      });
      const connection = await feature.connections.create(owner, {
        id: randomUUID(),
        projectId,
        name: "Original target",
        connector: "local-site",
        root: "local",
        directory: "site",
        publicUrl: "https://example.com/",
      });
      const marker = join(f.root, "published", "site", ".panda-site.json");
      race = () =>
        storage.records.update(owner, connection.id, connection.version, {
          name: "Updated target",
          publicUrl: connection.publicUrl,
          enabled: true,
        });

      await expect(feature.connections.test(owner, connection.id, connection.version)).rejects.toThrow("conflict");
      await expect(access(marker)).rejects.toMatchObject({ code: "ENOENT" });
      const current = (await feature.connections.owned(owner, connection.id)).connection;
      expect(current.version).toBe(connection.version + 1);
      expect((await feature.connections.test(owner, connection.id, current.version)).capabilities).toEqual([
        "site.publish",
      ]);
      await access(marker);
    } finally {
      await f.dispose();
    }
  },
  45000,
);

guarded(
  "publication and connection reads remain available while the native write locks are held",
  async () => {
    const f = await fixture();
    try {
      const documents = createMySQLDocumentStorage(f.sql);
      const extensions = createMySQLExtensionStores(f.sql, {
        documentTransaction: (work) => documents.session.transactionConnection(work),
      });
      const scoped = createDocumentScopedPublicationPersistence(f.sql, documents.session, extensions.publishing);
      const owner = "fixture-owner";
      const projectId = randomUUID();
      const connection = await scoped.connections.records.create(
        owner,
        {
          id: randomUUID(),
          projectId,
          name: "Original target",
          connector: "local-site",
          root: "local",
          directory: "site",
          publicUrl: "https://example.com/",
        },
        "local-site:/isolated/site",
      );
      const store = scoped.workflow("x-post");
      const { plan } = await store.prepare(owner, digest("read-while-locked"), {
        id: randomUUID(),
        projectId,
        sourceProjectId: projectId,
        spaceId: randomUUID(),
        connectionId: connection.id,
        payload: { posts: ["snapshot"] },
      });
      const update = { name: "Updated target", publicUrl: connection.publicUrl, enabled: true };
      let reading: Promise<unknown> | undefined;
      let writing: Promise<unknown> | undefined;
      try {
        await whileHolding(
          (hold) =>
            scoped.connections.transaction(async () => {
              await scoped.connections.records.update(owner, connection.id, connection.version, update);
              await hold();
            }),
          async () => {
            const read = Promise.all([
              scoped.connections.records.get(connection.id),
              scoped.connections.records.list(owner, projectId),
              scoped.connections.secrets.count(),
              scoped.connections.attempts.encryptedCount(),
              store.get(plan.id),
              store.queueState(owner, plan.id, plan.fingerprint),
              store.steps.effective(plan.id),
            ]);
            reading = read;
            const result = await settlesBefore(read, 1400);
            expect(result).not.toBe("waiting");
            if (result === "waiting") throw new Error("Publication reads waited for the write lock");
            const [record, list, secretCount, attemptCount, workflow, queue, steps] = result;
            expect(record.connection).toEqual(connection);
            expect(list).toEqual([connection]);
            expect([secretCount, attemptCount]).toEqual([0, 0]);
            expect(workflow.phase).toBe("prepared");
            expect(queue).toMatchObject({ ready: true, record: { phase: "prepared" } });
            expect(steps).toEqual([]);
            writing = scoped.connections.records.update(owner, connection.id, connection.version + 1, {
              ...update,
              name: "Committed second writer",
            });
            expect(await settlesBefore(writing, 100)).toBe("waiting");
          },
        );
        expect(await writing).toMatchObject({ name: "Committed second writer", version: connection.version + 2 });
      } finally {
        await reading?.catch(() => undefined);
        await writing?.catch(() => undefined);
      }
      const peer = createMySQLPublicationPersistence(f.sql);
      await documents.session.snapshot(async () => {
        expect((await scoped.connections.records.get(connection.id)).connection.name).toBe("Committed second writer");
        await peer.connections.records.update(owner, connection.id, connection.version + 2, {
          ...update,
          name: "Committed outside the snapshot",
        });
        expect((await scoped.connections.records.get(connection.id)).connection.name).toBe("Committed second writer");
      });
      expect((await scoped.connections.records.get(connection.id)).connection.name).toBe(
        "Committed outside the snapshot",
      );
      const session = new MySQLSession(f.sql, { mutexTable: "panda_force_publication_mutex" });
      const connectionName = () =>
        session.one<{ name: string }>(
          "SELECT JSON_UNQUOTE(JSON_EXTRACT(record,'$.name')) AS name FROM panda_force_publication_connections WHERE id=?",
          [connection.id],
        );
      await session.read(async () => {
        expect(await connectionName()).toEqual({ name: "Committed outside the snapshot" });
        await peer.connections.records.update(owner, connection.id, connection.version + 3, {
          ...update,
          name: "Committed outside the publication snapshot",
        });
        expect(await connectionName()).toEqual({ name: "Committed outside the snapshot" });
      });
      expect(await connectionName()).toEqual({ name: "Committed outside the publication snapshot" });
    } finally {
      await f.dispose();
    }
  },
  18000,
);

guarded(
  "publication read scopes reuse one connection and reject attempts to upgrade the snapshot",
  async () => {
    const f = await fixture({ max: 1 });
    try {
      const documents = createMySQLDocumentStorage(f.sql);
      const extensions = createMySQLExtensionStores(f.sql, {
        documentTransaction: (work) => documents.session.transactionConnection(work),
      });
      const scoped = createDocumentScopedPublicationPersistence(f.sql, documents.session, extensions.publishing);
      const owner = "fixture-owner";
      const projectId = randomUUID();
      const id = randomUUID();
      const input = {
        id,
        projectId,
        name: "Uncommitted target",
        connector: "local-site" as const,
        root: "local",
        directory: "site",
        publicUrl: "https://example.com/",
      };
      const store = scoped.workflow("x-post");
      const inputPlan = {
        id: randomUUID(),
        projectId,
        sourceProjectId: projectId,
        spaceId: randomUUID(),
        connectionId: id,
        payload: { posts: ["snapshot"] },
      };
      await expect(
        documents.session.transaction(async () => {
          await scoped.connections.records.create(owner, input, "local-site:/isolated/site");
          await store.prepare(owner, digest("single-connection"), inputPlan);
          expect((await scoped.connections.records.get(id)).connection.name).toBe(input.name);
          expect((await store.get(inputPlan.id)).phase).toBe("prepared");
          throw new Error("rollback publication and document write session");
        }),
      ).rejects.toThrow("rollback publication and document write session");
      expect(await scoped.connections.records.list(owner, projectId)).toEqual([]);
      await expect(store.get(inputPlan.id)).rejects.toMatchObject({ code: "notFound" });

      let reservedWrites = 0;
      const session = new MySQLSession(f.sql, {
        mutexTable: "panda_force_publication_mutex",
        transactionConnection: (work) => {
          reservedWrites++;
          return documents.session.transactionConnection(work);
        },
        readConnection: (read) => documents.session.readConnection(read),
      });
      await documents.session.snapshot(() =>
        session.read(async () => {
          expect(await session.one("SELECT 1 AS n")).toEqual({ n: 1 });
          await expect(session.write(() => {})).rejects.toThrow("databaseWriteTransactionRequired");
          await expect(
            session.execute("DELETE FROM panda_force_publication_connections WHERE id=?", [id]),
          ).rejects.toThrow("databaseWriteTransactionRequired");
        }),
      );
      expect(reservedWrites).toBe(0);
    } finally {
      await f.dispose();
    }
  },
  18000,
);

guarded(
  "publication migration preserves scoped records, ciphertext, large snapshots and unresolved workflow history",
  async () => {
    const f = await fixture();
    let clock = 100000;
    try {
      const path = join(f.root, "publication.sqlite"),
        db = new Database(path, { create: true });
      db.exec("PRAGMA foreign_keys=ON");
      const records = new ConnectionRepository(db),
        secrets = new CredentialRepository(db, () => clock),
        accounts = new SocialAccountRepository(db),
        attempts = new OAuthAttempts(db, () => clock),
        sites = new PublicationRepository(db, () => clock),
        workflows = new WorkflowRepository(db, "x-post", () => clock);
      const projectId = randomUUID(),
        connectionId = randomUUID(),
        input = {
          id: connectionId,
          projectId,
          connector: "local-site" as const,
          name: "Frozen target",
          root: "local",
          directory: "site",
          publicUrl: "https://example.com/",
        };
      const connection = records.create("owner", input, "/isolated/fixture/site");
      const envelope = {
        version: 1 as const,
        keyId: "fixture-key",
        nonce: "a",
        tag: "b",
        ciphertext: "ciphertext-preserved",
      };
      const binding = { ownerId: "owner", connectionId, connectorId: "local-site" };
      secrets.put(binding, 0, envelope);
      const refresh = secrets.acquire(binding, 1);
      secrets.dispatch(binding, refresh);
      clock += 61000;
      const accountId = randomUUID(),
        storedAccount = {
          ownerId: "owner",
          configurationId: randomUUID(),
          configuration: digest("configuration"),
          secret: envelope,
          credentialRevision: 0,
          connection: {
            id: accountId,
            projectId,
            name: "Frozen social account",
            provider: "x" as const,
            enabled: true,
            version: 1,
            createdAt: clock,
            updatedAt: clock,
            application: {
              clientId: "fixture-client",
              callbackUrl: "https://example.com/api/publication-accounts/x/callback",
              confidential: false,
            },
          },
        };
      accounts.create(storedAccount);
      const attempt = attempts.reserve({
        ownerId: "owner",
        projectId,
        connectionId: accountId,
        connectionVersion: 1,
        providerId: "x",
        configuration: storedAccount.configuration,
      });
      const oauthState = "a".repeat(43),
        preparedAttempt = attempts.prepare("owner", attempt.id, oauthState, envelope, () => {});
      const payload = JSON.stringify({ frozen: "多語🙂".repeat(180000) }),
        hash = digest(payload),
        bytes = Buffer.byteLength(payload);
      db.query("INSERT INTO publication_snapshots(hash,payload,bytes) VALUES(?,?,?)").run(hash, payload, bytes);
      const workflow = workflows.prepare("owner", digest("legacy-identity"), {
        id: randomUUID(),
        projectId,
        spaceId: randomUUID(),
        connectionId,
        payload: { posts: ["frozen"] },
      });
      workflows.queue("owner", workflow.plan.id, workflow.plan.fingerprint, () => {});
      const oldLease = workflows.leases.acquire()!,
        pending = workflows.steps.intent(oldLease, "post.1", "post.create", { text: "frozen" }).step;
      workflows.finish(oldLease, "needsAttention", null, "outcomeUnknown");
      const captured = workflows.recovery.capture("owner", workflow.plan.id, pending.id),
        evidence = workflows.recovery.record("owner", workflow.plan.id, pending.id, captured.stateToken, {
          status: "match",
          result: { postId: "123" },
          details: { remoteId: "123" },
        });
      const frozen = workflows.get(workflow.plan.id);
      expect(accounts.encryptedCount()).toBe(1);
      expect(attempts.encryptedCount()).toBe(1);
      expect(sites.list("owner", workflow.plan.spaceId)).toEqual([]);
      db.close();
      const sourceBytes = await readFile(path);
      await migrateConnectionSnapshot({ sql: f.sql, snapshotPath: path, migrationId: "connections-v1" });
      await migrateDeliverySnapshot({ sql: f.sql, snapshotPath: path, migrationId: "delivery-v1" });
      await migrateDeliverySnapshot({ sql: f.sql, snapshotPath: path, migrationId: "delivery-v1" });
      expect(await readFile(path)).toEqual(sourceBytes);
      const first = createMySQLPublicationPersistence(f.sql, () => clock),
        second = createMySQLPublicationPersistence(f.sql, () => clock),
        store = first.workflow("x-post");
      expect((await first.connections.records.get(connectionId)).connection).toEqual(connection);
      expect(await first.connections.records.list("other", projectId)).toEqual([]);
      expect(await first.connections.accounts.get("owner", accountId)).toEqual(storedAccount);
      expect(await first.connections.attempts.lookup("owner", oauthState)).toEqual(preparedAttempt);
      await expect(first.connections.attempts.lookup("other", oauthState)).rejects.toThrow("authorizationExpired");
      expect(await first.connections.secrets.get(binding)).toMatchObject({
        envelope,
        metadata: { revision: 1, refreshState: "uncertain" },
      });
      await expect(first.connections.secrets.acquire(binding, 1)).rejects.toThrow("refreshFailed");
      expect(await store.get(workflow.plan.id)).toEqual(frozen);
      expect(await first.workflow("x-article").leases.acquire()).toBeNull();
      await expect(store.owned("other", workflow.plan.id)).rejects.toThrow("notFound");
      await expect(
        store.queue("owner", workflow.plan.id, workflow.plan.fingerprint, async () => {}, true),
      ).rejects.toThrow("conflict");
      await expect(
        store.recovery.adopt("owner", workflow.plan.id, evidence.id, async () => {
          await Promise.resolve();
          throw Error("revoked");
        }),
      ).rejects.toThrow("revoked");
      expect((await store.get(workflow.plan.id)).resolutions).toEqual([]);
      await f.sql.unsafe(
        "CREATE TRIGGER reject_recovery_settlement BEFORE UPDATE ON panda_force_publication_jobs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture settlement rejected'",
      );
      await expect(store.recovery.adopt("owner", workflow.plan.id, evidence.id, async () => {})).rejects.toThrow(
        "fixture settlement rejected",
      );
      expect(await store.get(workflow.plan.id)).toEqual(frozen);
      await f.sql.unsafe("DROP TRIGGER reject_recovery_settlement");
      const decision = await store.recovery.adopt("owner", workflow.plan.id, evidence.id, async () => {});
      expect(
        await second.workflow("x-post").recovery.adopt("owner", workflow.plan.id, evidence.id, async () => {}),
      ).toEqual(decision);
      await store.queue("owner", workflow.plan.id, workflow.plan.fingerprint, async () => {}, true);
      let sends = 0;
      const worker = new MySQLWorkflowWorker(
        store,
        {
          authorize: async () => async () => {},
          execute: async (_owner, _plan, effects) =>
            effects.run("post.1", "post.create", { text: "frozen" }, async () => {
              sends++;
              return null;
            }),
        },
        (code) => {
          throw Error(code);
        },
      );
      worker.wake();
      await worker.idle();
      await worker.stop();
      expect(sends).toBe(0);
      expect((await store.get(workflow.plan.id)).phase).toBe("completed");
      const nativeInput = {
        id: randomUUID(),
        projectId,
        sourceProjectId: projectId,
        spaceId: randomUUID(),
        connectionId,
        payload: { posts: ["native"] },
      };
      const nativeIdentity = digest("native-identity"),
        native = await store.prepare("owner", nativeIdentity, nativeInput);
      expect(await store.prepare("owner", nativeIdentity, { ...nativeInput, id: randomUUID() })).toEqual(native);
      await expect(store.prepare("other", nativeIdentity, nativeInput)).rejects.toThrow("notFound");
      await expect(
        store.prepare("owner", nativeIdentity, { ...nativeInput, payload: { posts: ["changed"] } }),
      ).rejects.toThrow("conflict");
      await expect(
        store.queue("owner", native.plan.id, native.plan.fingerprint, async () => {
          await Promise.resolve();
          throw Error("revoked");
        }),
      ).rejects.toThrow("revoked");
      expect((await store.get(native.plan.id)).confirmations).toHaveLength(0);
      await f.sql.unsafe(`
        CREATE TRIGGER reject_workflow_queue BEFORE UPDATE ON panda_force_publication_jobs FOR EACH ROW
        BEGIN IF NEW.phase='queued' THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture queue rejected';
        END IF; END
      `);
      await expect(store.queue("owner", native.plan.id, native.plan.fingerprint, async () => {})).rejects.toThrow(
        "fixture queue rejected",
      );
      expect(await store.get(native.plan.id)).toEqual(native);
      await f.sql.unsafe("DROP TRIGGER reject_workflow_queue");
      const queued = await store.queue("owner", native.plan.id, native.plan.fingerprint, async () => {});
      expect(queued.confirmations).toHaveLength(1);
      expect(
        await store.queue("owner", native.plan.id, native.plan.fingerprint, async () => {
          throw Error("duplicate authorization");
        }),
      ).toEqual(queued);
      const claims = await Promise.all([store.leases.acquire(), second.workflow("x-post").leases.acquire()]),
        lease = claims.find(Boolean)!;
      expect(claims.filter(Boolean)).toHaveLength(1);
      const sent = await store.steps.intent(lease, "post.native", "post.create", { text: "native" });
      expect(sent.send).toBe(true);
      expect(sent.step.id).toBeGreaterThan(pending.id);
      await expect(store.wait(lease, clock + 1_000)).rejects.toThrow("outcomeUnknown");
      await expect(store.finish(lease, "completed", null, null)).rejects.toThrow("outcomeUnknown");
      expect((await store.get(lease.id)).phase).toBe("running");
      const independentSteps = second.workflow("x-post").steps;
      expect(await independentSteps.list(lease.id)).toEqual([sent.step]);
      await expect(store.steps.allowRetry(lease.id)).rejects.toThrow("outcomeUnknown");
      expect(await independentSteps.intent(lease, "post.native", "post.create", { text: "native" })).toEqual({
        step: sent.step,
        send: false,
      });
      await expect(independentSteps.intent(lease, "post.native", "post.create", { text: "altered" })).rejects.toThrow(
        "conflict",
      );
      expect(await independentSteps.list(lease.id)).toEqual([sent.step]);
      await store.observations.record(lease, "fixture.state", {}, { status: "read" });
      await store.cancel("owner", native.plan.id);
      await expect(store.steps.intent(lease, "post.cancelled", "post.create", {})).rejects.toThrow("cancelled");
      await store.steps.settle(lease, sent.step.id, "succeeded", { postId: "456" }, null);
      expect((await store.finish(lease, "failed", null, "cancelled")).phase).toBe("cancelled");
      expect(await store.list("owner", nativeInput.spaceId)).toEqual([]);
      expect(await store.list("owner", nativeInput.spaceId, projectId)).toHaveLength(1);
      const parent = await store.get(native.plan.id),
        childInput = { ...nativeInput, id: randomUUID() };
      await expect(
        store.lineage.create("owner", parent.plan.id, parent.continuationToken, childInput, async () => {
          throw Error("revoked");
        }),
      ).rejects.toThrow("revoked");
      const readParentIdentity = () => f.sql`
        SELECT p.identity, j.leaseFence FROM panda_force_publication_plans p
        JOIN panda_force_publication_jobs j ON j.id=p.id WHERE p.id=${parent.plan.id}`;
      const identityBefore = await readParentIdentity();
      await f.sql.unsafe(`CREATE TRIGGER reject_successor_fence BEFORE UPDATE ON panda_force_publication_jobs
        FOR EACH ROW BEGIN IF NEW.leaseFence > OLD.leaseFence THEN
          SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture successor fence rejected';
        END IF; END`);
      try {
        await expect(
          store.lineage.create("owner", parent.plan.id, parent.continuationToken, childInput, async () => {}),
        ).rejects.toThrow("fixture successor fence rejected");
        const independent = second.workflow("x-post");
        expect(await independent.get(parent.plan.id)).toEqual(parent);
        await expect(independent.get(childInput.id)).rejects.toThrow("notFound");
        expect(await readParentIdentity()).toEqual(identityBefore);
      } finally {
        await f.sql.unsafe("DROP TRIGGER reject_successor_fence");
      }
      const child = await store.lineage.create(
        "owner",
        parent.plan.id,
        parent.continuationToken,
        childInput,
        async () => {},
      );
      expect(child.lineage.depth).toBe(1);
      expect(child.lineage.steps[0]?.result).toEqual({ postId: "456" });
      expect(
        (
          await store.lineage.create(
            "owner",
            parent.plan.id,
            parent.continuationToken,
            { ...childInput, id: randomUUID() },
            async () => {},
          )
        ).plan.id,
      ).toBe(child.plan.id);
      await store.queue("owner", child.plan.id, child.plan.fingerprint, async () => {});
      const nextLease = (await store.leases.acquire())!;
      expect(nextLease.id).toBe(child.plan.id);
      const nextStep = await store.steps.intent(nextLease, "post.next", "post.create", {});
      await store.steps.settle(nextLease, nextStep.step.id, "succeeded", { postId: "457" }, null);
      await store.observations.record(nextLease, "fixture.state", {}, { status: "updated" });
      await store.finish(nextLease, "failed", null, "rateLimited");
      const predecessor = await store.get(child.plan.id);
      const grandchild = await store.lineage.create(
        "owner",
        child.plan.id,
        predecessor.continuationToken,
        { ...childInput, id: randomUUID() },
        async () => {},
      );
      expect(grandchild.lineage).toMatchObject({
        rootId: parent.plan.id,
        predecessorId: child.plan.id,
        successorId: null,
        depth: 2,
        confirmations: 2,
        steps: [
          { id: sent.step.id, sourceJobId: parent.plan.id, result: { postId: "456" } },
          { id: nextStep.step.id, sourceJobId: child.plan.id, result: { postId: "457" } },
        ],
        observations: [{ key: "fixture.state", result: { status: "updated" } }],
      });
      const session = new MySQLSession(f.sql, {
          mutexTable: "panda_force_publication_mutex",
          numericColumns: ["bytes", "chunkCount", "ordinal"],
        }),
        snapshots = new MySQLPublicationSnapshots(session);
      expect(await snapshots.get(hash)).toBe(payload);
      const count = await f.sql.unsafe(
        "SELECT COUNT(*) n,MAX(bytes) largest FROM panda_force_publication_snapshot_chunks",
      );
      expect(Number(count[0].n)).toBeGreaterThan(16);
      expect(Number(count[0].largest)).toBeLessThanOrEqual(65536);
      await f.sql.unsafe(
        "UPDATE panda_force_publication_snapshot_chunks SET digest=? WHERE snapshotId=? AND ordinal=1",
        ["0".repeat(64), hash],
      );
      await expect(snapshots.get(hash)).rejects.toThrow("snapshotUnavailable");
      await f.sql.unsafe(
        "UPDATE panda_force_publication_snapshot_chunks SET digest=SHA2(payload,256) WHERE snapshotId=? AND ordinal=1",
        [hash],
      );
      await f.sql.unsafe(
        "UPDATE panda_force_publication_snapshot_chunks SET ordinal=9999 WHERE snapshotId=? AND ordinal=1",
        [hash],
      );
      await expect(snapshots.get(hash)).rejects.toThrow("snapshotUnavailable");
      await f.sql.unsafe(
        "UPDATE panda_force_publication_snapshot_chunks SET ordinal=1 WHERE snapshotId=? AND ordinal=9999",
        [hash],
      );
      expect(await snapshots.get(hash)).toBe(payload);
      const nativePayload = JSON.stringify({ native: "chunk-bound".repeat(150000) }),
        nativeHash = digest(nativePayload);
      await expect(
        session.write(async () => {
          await snapshots.put(nativePayload);
          throw Error("rollback");
        }),
      ).rejects.toThrow("rollback");
      expect(
        await f.sql.unsafe("SELECT hash FROM panda_force_publication_snapshots WHERE hash=?", [nativeHash]),
      ).toHaveLength(0);
      expect(
        await f.sql.unsafe("SELECT ordinal FROM panda_force_publication_snapshot_chunks WHERE snapshotId=?", [
          nativeHash,
        ]),
      ).toHaveLength(0);
      expect(await snapshots.put(nativePayload)).toBe(nativeHash);
      expect(await snapshots.get(nativeHash)).toBe(nativePayload);
      const key = mysqlConnectionKey(f.root, first.connections, {});
      await expect(key.ready()).rejects.toThrow("keyUnavailable");
      await expect(access(key.path)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await f.dispose();
    }
  },
  180000,
);

guarded(
  "account acceptance rolls back credentials and consent save together in SQLite and MySQL",
  async () => {
    const f = await fixture();
    const localPath = join(f.root, "accounts.sqlite");
    const sqlite = new Database(localPath);
    try {
      const project = randomUUID();
      const owner = "fixture-owner";
      const native = createMySQLPublicationPersistence(f.sql);
      for (const kind of ["sqlite", "mysql"] as const) {
        let exchanges = 0;
        let checks = 0;
        const options = {
          stateRoot: join(f.root, kind),
          sourceRoots: () => [],
          requireProject(id: string) {
            expect(id).toBe(project);
            return undefined;
          },
          env: {},
          providers: {
            x: (config: AccountApplication) =>
              new XOAuthProvider(config, {
                async request(url) {
                  if (url.endsWith("/token")) {
                    exchanges++;
                    return {
                      token_type: "bearer",
                      access_token: "fixture-access",
                      refresh_token: "fixture-refresh",
                      expires_in: 7200,
                      scope: "users.read tweet.read tweet.write offline.access",
                    };
                  }
                  checks++;
                  return { data: { id: "12345", username: "fixture_user", name: "Fixture User" } };
                },
              }),
          },
        };
        const feature =
          kind === "sqlite"
            ? createApplicationSQLiteConnections({ ...options, db: sqlite })
            : await createApplicationMySQLConnections({ ...options, storage: native.connections });
        const account = await feature.accounts.create(owner, {
          id: randomUUID(),
          projectId: project,
          name: "Fixture",
          provider: "x",
          application: {
            clientId: "fixture-client",
            callbackUrl: "https://example.com/api/publication-accounts/x/callback",
          },
        });
        const before = await feature.accounts.detail(owner, account.id);
        const start = await feature.consent.start(owner, account.id);
        const state = new URL(start.url).searchParams.get("state")!;
        const credentialCount = async () => {
          if (kind === "mysql") return native.connections.secrets.count();
          const reader = new Database(localPath, { readonly: true });
          try {
            return reader.query<{ total: number }, []>("SELECT COUNT(*) AS total FROM publication_credentials").get()!
              .total;
          } finally {
            reader.close();
          }
        };
        const fixtureError = "fixture consent completion failure";
        if (kind === "sqlite")
          sqlite.exec(`CREATE TRIGGER fixture_reject_completion BEFORE UPDATE ON publication_oauth_attempts
          WHEN NEW.phase='complete' BEGIN SELECT RAISE(ABORT,'${fixtureError}'); END`);
        else
          await f.sql
            .unsafe(`CREATE TRIGGER fixture_reject_completion BEFORE UPDATE ON panda_force_publication_oauth_attempts
          FOR EACH ROW BEGIN IF NEW.phase='complete' THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='${fixtureError}'; END IF; END`);
        await expect(feature.consent.callback(owner, state, "fixture-code")).rejects.toThrow(fixtureError);
        expect(await feature.accounts.detail(owner, account.id)).toEqual(before);
        expect(await credentialCount()).toBe(0);
        expect((await feature.consent.status(owner, start.id)).phase).toBe("verifying");
        if (kind === "sqlite") sqlite.exec("DROP TRIGGER fixture_reject_completion");
        else await f.sql.unsafe("DROP TRIGGER fixture_reject_completion");

        const accepted = await feature.consent.verify(owner, start.id);
        expect(accepted.phase).toBe("complete");
        const after = await feature.accounts.detail(owner, account.id);
        expect(after.version).toBe(before.version + 1);
        expect(after.grant?.credentialRevision).toBe(1);
        expect(await credentialCount()).toBe(1);
        expect(await feature.consent.callback(owner, state, "fixture-code")).toEqual(accepted);
        expect({ exchanges, checks }).toEqual({ exchanges: 1, checks: 2 });
      }
    } finally {
      sqlite.close();
      await f.dispose();
    }
  },
  45000,
);

guarded(
  "native delivery commits the intent before dispatch and does not replay an unknown remote outcome",
  async () => {
    const f = await fixture();
    const observer = await f.sql.reserve();
    try {
      const store = createMySQLPublicationPersistence(f.sql).workflow("x-post");
      const projectId = randomUUID(),
        owner = "fixture-owner";
      const { plan } = await store.prepare(owner, digest("commit-before-dispatch"), {
        id: randomUUID(),
        projectId,
        sourceProjectId: projectId,
        spaceId: randomUUID(),
        connectionId: randomUUID(),
        payload: { posts: ["native"] },
      });
      await store.queue(owner, plan.id, plan.fingerprint, async () => {});
      const lease = (await store.leases.acquire())!;
      const authorize = async () => {};
      const effects = mysqlWorkflowEffects(
        store,
        { authorize: async () => authorize, execute: async () => null },
        owner,
        plan,
        lease,
        authorize,
      );
      const readSteps = () =>
        observer.unsafe("SELECT outcome, attempt FROM panda_force_publication_steps WHERE jobId=? AND stepKey=?", [
          plan.id,
          "post.native",
        ]);
      let dispatches = 0;
      const dispatch = async () => {
        dispatches++;
        expect(await readSteps()).toEqual([{ outcome: "pending", attempt: 1 }]);
        throw new RemoteOperationError("outcomeUnknown", "unknown");
      };
      expect(await readSteps()).toEqual([]);
      for (let attempt = 0; attempt < 2; attempt++) {
        await expect(effects.run("post.native", "post.create", { text: "native" }, dispatch)).rejects.toMatchObject({
          outcome: "unknown",
        });
      }
      expect(dispatches).toBe(1);
      expect(await readSteps()).toEqual([{ outcome: "pending", attempt: 1 }]);
    } finally {
      observer.release();
      await f.dispose();
    }
  },
  45000,
);

guarded(
  "native OAuth callback claims once and abandons an exchanged code when project access changes",
  async () => {
    const f = await fixture();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const storage = createMySQLPublicationPersistence(f.sql).connections;
      const owner = "fixture-owner";
      const projectId = randomUUID();
      let allowed = true;
      let exchanges = 0;
      const feature = await createApplicationMySQLConnections({
        storage,
        stateRoot: f.root,
        sourceRoots: () => [],
        requireProject: async (id) => {
          expect(id).toBe(projectId);
          if (!allowed) throw new Error("project access changed");
        },
        env: {},
        providers: {
          x: (config) =>
            new XOAuthProvider(config, {
              async request(url) {
                if (url.endsWith("/token")) {
                  exchanges++;
                  entered.resolve();
                  await release.promise;
                  return {
                    token_type: "bearer",
                    access_token: "fixture-access",
                    refresh_token: "fixture-refresh",
                    expires_in: 7200,
                    scope: "users.read tweet.read tweet.write offline.access",
                  };
                }
                return { data: { id: "12345", username: "fixture_user", name: "Fixture User" } };
              },
            }),
        },
      });
      const account = await feature.accounts.create(owner, {
        id: randomUUID(),
        projectId,
        name: "Fixture",
        provider: "x",
        application: {
          clientId: "fixture-client",
          callbackUrl: "https://example.com/api/publication-accounts/x/callback",
        },
      });
      const attempt = await feature.consent.start(owner, account.id);
      const state = new URL(attempt.url).searchParams.get("state")!;
      const first = feature.consent.callback(owner, state, "fixture-code");
      await entered.promise;
      expect((await feature.consent.callback(owner, state, "fixture-code")).phase).toBe("exchanging");
      expect(exchanges).toBe(1);
      allowed = false;
      release.resolve();
      await expect(first).rejects.toThrow("project access changed");
      expect((await feature.consent.status(owner, attempt.id)).phase).toBe("failed");
      expect(await storage.secrets.count()).toBe(0);
      allowed = true;
      expect((await feature.consent.callback(owner, state, "fixture-code")).phase).toBe("failed");
      expect(exchanges).toBe(1);
    } finally {
      release.resolve();
      await f.dispose();
    }
  },
  45000,
);

guarded(
  "native account composition fences asynchronous ownership, callback replay and unknown refresh without opening SQLite",
  async () => {
    const f = await fixture();
    try {
      const storage = createMySQLPublicationPersistence(f.sql),
        project = randomUUID(),
        owner = "owner";
      let permitted = true,
        calls = 0,
        expires = 7200,
        block: Promise<void> | undefined,
        entered: (() => void) | undefined;
      const feature = await createApplicationMySQLConnections({
        storage: storage.connections,
        stateRoot: f.root,
        sourceRoots: () => [],
        requireProject: async (id) => {
          await Promise.resolve();
          if (!permitted || id !== project) throw Error("revoked");
        },
        env: {},
        providers: {
          x: (config) =>
            new XOAuthProvider(config, {
              request: async (url) => {
                calls++;
                if (url.endsWith("/token")) {
                  entered?.();
                  await block;
                  return {
                    token_type: "bearer",
                    access_token: "fixture-access",
                    refresh_token: "fixture-refresh",
                    expires_in: expires,
                    scope: "users.read tweet.read tweet.write offline.access",
                  };
                }
                return { data: { id: "12345", username: "fixture_user", name: "Fixture User" } };
              },
            }),
        },
      });
      const account = await feature.accounts.create(owner, {
        id: randomUUID(),
        projectId: project,
        name: "Fixture",
        provider: "x",
        application: {
          clientId: "fixture-client",
          callbackUrl: "https://example.com/api/publication-accounts/x/callback",
        },
      });
      const authorization = await feature.consent.start(owner, account.id),
        state = new URL(authorization.url).searchParams.get("state")!;
      let release!: () => void;
      block = new Promise((resolve) => {
        release = resolve;
      });
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const completing = feature.consent.callback(owner, state, "fixture-code");
      await started;
      expect((await feature.consent.callback(owner, state, "fixture-code")).phase).toBe("exchanging");
      release();
      const complete = await completing;
      expect(complete.phase).toBe("complete");
      expect(calls).toBe(2);
      expect(await feature.consent.callback(owner, state, "replayed-code")).toEqual(complete);
      expect(calls).toBe(2);
      const current = await feature.accounts.detail(owner, account.id),
        token = await feature.accountTokens.access(owner, account.id, current.version, ["tweet.write"]);
      expect(token.accessToken).toBe("fixture-access");
      permitted = false;
      await expect(token.guard()).rejects.toThrow("revoked");
      permitted = true;
      expect((await feature.accounts.list(owner, project))[0]?.account?.id).toBe("12345");
      const socialSpace = randomUUID(),
        variantId = randomUUID(),
        sent: Record<string, unknown>[] = [];
      const source = {
        documentId: randomUUID(),
        revisionId: randomUUID(),
        sourceHash: digest("source"),
        variantId,
        variantDigest: digest("variant"),
        templateId: "technical",
        templateVersion: "1",
        formatterVersion: "2",
      };
      let uncertainWrite = false;
      let recoveryChecks = 0;
      let rejectRecoveryOn = 0;
      const social = createMySQLSocialPublicationFeature({
        workflow: storage.workflow,
        accounts: mysqlSocialAccounts(feature.accounts, feature.accountTokens),
        sources: {
          capture: async (_owner, selectedVariant) => ({
            projectId: project,
            spaceId: socialSpace,
            source: {
              ...source,
              revisionId: selectedVariant,
              variantId: selectedVariant,
              variantDigest: digest(selectedVariant),
            },
            media: [],
            content: { format: "x-thread", posts: ["first", "second"], postMedia: [[], []] },
          }),
          authorize: async () => async () => {
            await Promise.resolve();
            if (!permitted) throw Error("source-revoked");
          },
          space: async () => async () => {
            await Promise.resolve();
            if (!permitted || ++recoveryChecks === rejectRecoveryOn) throw Error("source-revoked");
          },
          async readImage() {
            throw Error("unused");
          },
          article() {
            throw Error("unused");
          },
        },
        transport: {
          async request(_path, access, body, method) {
            await access.guard();
            if (method === "GET")
              return { data: { id: "901", text: "first", author_id: "12345", created_at: new Date().toISOString() } };
            expect(
              await f.sql.unsafe("SELECT id FROM panda_force_publication_steps WHERE outcome='pending'"),
            ).toHaveLength(1);
            sent.push(JSON.parse(body!));
            if (uncertainWrite) throw new RemoteOperationError("platformUnavailable", "unknown");
            return { data: { id: String(200 + sent.length), text: "confirmed" } };
          },
        },
      });
      try {
        const plan = await social.service.prepare(owner, { id: randomUUID(), variantId, connectionId: account.id });
        const command = {
          id: plan.plan.id,
          kind: plan.plan.kind,
          fingerprint: plan.plan.fingerprint,
          acceptPlatformCosts: true,
          acceptPlatformEligibility: true,
        };
        permitted = false;
        await expect(social.service.submit(owner, command)).rejects.toThrow("source-revoked");
        permitted = true;
        expect(sent).toHaveLength(0);
        expect((await storage.workflow("x-post").get(plan.plan.id)).confirmations).toHaveLength(0);
        await social.service.submit(owner, command);
        await social.idle();
        const complete = await social.service.detail(owner, "x-post", plan.plan.id);
        expect(complete.phase).toBe("completed");
        expect(complete.steps.map((step) => step.id)).toEqual([1, 2]);
        expect(sent).toEqual([{ text: "first" }, { text: "second", reply: { in_reply_to_tweet_id: "201" } }]);
        await social.service.submit(owner, command);
        await social.idle();
        expect(sent).toHaveLength(2);
        uncertainWrite = true;
        const secondPlan = await social.service.prepare(owner, {
          id: randomUUID(),
          variantId: randomUUID(),
          connectionId: account.id,
        });
        const identity = {
          id: secondPlan.plan.id,
          kind: secondPlan.plan.kind,
          fingerprint: secondPlan.plan.fingerprint,
        };
        await social.service.submit(owner, { ...identity, acceptPlatformCosts: true, acceptPlatformEligibility: true });
        await social.idle();
        const workflow = storage.workflow("x-post");
        const unknown = await workflow.owned(owner, identity.id);
        expect(unknown.phase).toBe("needsAttention");
        const inspect = { ...identity, stepId: unknown.steps[0]!.id, remoteId: "901", acceptLookupCosts: true };
        recoveryChecks = 0;
        rejectRecoveryOn = 3;
        await expect(social.recovery.inspect(owner, inspect)).rejects.toThrow("source-revoked");
        expect(recoveryChecks).toBe(3);
        expect(await workflow.owned(owner, identity.id)).toEqual(unknown);
        rejectRecoveryOn = 0;
        const evidence = await social.recovery.inspect(owner, inspect);
        expect(evidence.status).toBe("match");
        const adopt = { ...identity, evidenceId: evidence.id, acceptExistingResult: true };
        const beforeAdoption = await workflow.owned(owner, identity.id);
        recoveryChecks = 0;
        rejectRecoveryOn = 2;
        await expect(social.recovery.adopt(owner, adopt)).rejects.toThrow("source-revoked");
        expect(recoveryChecks).toBe(2);
        expect(await workflow.owned(owner, identity.id)).toEqual(beforeAdoption);
        rejectRecoveryOn = 0;
        expect((await social.recovery.adopt(owner, adopt)).resolutions).toHaveLength(1);
        expect(sent).toHaveLength(3);
      } finally {
        await social.stop();
      }
      const target = await feature.accounts.accessTarget(owner, account.id),
        binding = { ownerId: owner, connectionId: account.id, connectorId: "x" };
      const lease = await storage.connections.secrets.acquire(binding, target.credentialRevision);
      await storage.connections.secrets.dispatch(binding, lease);
      await storage.connections.secrets.release(binding, lease);
      await expect(feature.accountTokens.access(owner, account.id, current.version, ["tweet.write"])).rejects.toThrow(
        "refreshFailed",
      );
      expect(calls).toBe(2);
      const files = await readdir(f.root);
      expect(files.some((name) => name.endsWith(".sqlite"))).toBe(false);
      const publicText = JSON.stringify(await feature.accounts.detail(owner, account.id));
      expect(publicText).not.toContain("fixture-access");
      expect(publicText).not.toContain("fixture-refresh");
      const existingKey = await readFile(join(f.root, "config", "connection-key"));
      await createApplicationMySQLConnections({
        storage: storage.connections,
        stateRoot: f.root,
        sourceRoots: () => [],
        requireProject: () => {},
        env: {},
      });
      expect(await readFile(join(f.root, "config", "connection-key"))).toEqual(existingKey);
      const content = Buffer.from("<h1>Frozen native site</h1>"),
        spaceId = randomUUID(),
        build = {
          id: randomUUID(),
          site: { title: "Fixture", url: "https://example.com", basePath: "/", locale: "en" },
          engine: "hexo" as const,
          inputHash: digest("fixture"),
          sources: [],
          image: null,
        },
        artifact = {
          protocol: 1 as const,
          bytes: content.length,
          files: [{ path: "index.html", data: content.toString("base64"), sha256: digest(content) }],
        };
      const documents = createMySQLDocumentStorage(f.sql);
      const extensions = createMySQLExtensionStores(f.sql, {
        documentTransaction: (work) => documents.session.transactionConnection(work),
      });
      const scoped = createDocumentScopedPublicationPersistence(f.sql, documents.session, extensions.publishing);
      let revokeInsideFence = false;
      let captures = 0;
      const fences: boolean[] = [];
      const sites = createMySQLSitePublicationFeature({
        store: scoped.site,
        workflow: scoped.workflow,
        connectionFeature: await createApplicationMySQLConnections({
          storage: scoped.connections,
          stateRoot: f.root,
          sourceRoots: () => [],
          requireProject: () => {},
          env: {},
        }),
        owner: () => owner,
        sources: {
          authorize: () => ({
            async assertCurrent() {
              const session = await documents.session.one<{ locks: number | string }>(
                `SELECT COUNT(DISTINCT OBJECT_NAME) AS locks
                  FROM performance_schema.data_locks
                  WHERE THREAD_ID=PS_CURRENT_THREAD_ID() AND OBJECT_SCHEMA=DATABASE()
                    AND LOCK_TYPE='RECORD' AND LOCK_STATUS='GRANTED'
                    AND OBJECT_NAME IN ('panda_force_document_mutex','panda_force_publishing_guard','panda_force_publication_mutex')`,
              );
              const locked = Number(session?.locks);
              expect([0, 3]).toContain(locked);
              const inside = locked === 3;
              fences.push(inside);
              if (!permitted || (inside && revokeInsideFence)) throw Error("revoked");
            },
            assertDestination() {},
          }),
          async capture() {
            captures++;
            return { projectId: project, spaceId, build, artifact };
          },
        },
        socialSources: {
          capture() {
            throw Error("unused");
          },
          authorize: () => () => {},
          space: () => () => {},
          async readImage() {
            throw Error("unused");
          },
          article() {
            throw Error("unused");
          },
        },
      });
      try {
        const connection = await sites.connections.create(owner, {
          id: randomUUID(),
          projectId: project,
          name: "Native site",
          connector: "local-site",
          root: "local",
          directory: "native",
          publicUrl: "https://example.com/",
        });
        const request = {
          id: randomUUID(),
          connectionId: connection.id,
          connectionVersion: connection.version,
          buildId: build.id,
        };
        const beforeSnapshots = await f.sql.unsafe("SELECT hash FROM panda_force_publication_snapshots");
        revokeInsideFence = true;
        await expect(sites.service.prepare(owner, request)).rejects.toThrow("revoked");
        expect(fences.splice(0)).toEqual([false, true]);
        await expect(scoped.site.owned(owner, request.id)).rejects.toMatchObject({ status: 404 });
        expect(await f.sql.unsafe("SELECT hash FROM panda_force_publication_snapshots")).toEqual(beforeSnapshots);
        revokeInsideFence = false;
        const publication = await sites.service.prepare(owner, request);
        expect(fences.splice(0)).toEqual([false, true]);
        expect(await sites.service.prepare(owner, request)).toEqual(publication);
        expect(captures).toBe(2);
        expect(fences.splice(0)).toEqual([false]);
        revokeInsideFence = true;
        await expect(sites.service.publish(owner, publication.plan.id, publication.plan.fingerprint)).rejects.toThrow(
          "revoked",
        );
        expect(fences.splice(0)).toEqual([false, true]);
        expect((await scoped.site.owned(owner, publication.plan.id)).job.phase).toBe("prepared");
        revokeInsideFence = false;
        permitted = false;
        await expect(sites.service.publish(owner, publication.plan.id, publication.plan.fingerprint)).rejects.toThrow(
          "revoked",
        );
        permitted = true;
        expect((await sites.service.detail(owner, publication.plan.id)).job.phase).toBe("prepared");
        await sites.service.publish(owner, publication.plan.id, publication.plan.fingerprint);
        await sites.idle();
        expect((await sites.service.detail(owner, publication.plan.id)).job.phase).toBe("published");
        expect(await readFile(join(f.root, "published", "native", "current", "index.html"), "utf8")).toBe(
          content.toString(),
        );
        expect(await f.sql.unsafe("SELECT hash FROM panda_force_publication_snapshots")).toHaveLength(0);
        const uncertain = await sites.service.prepare(owner, { ...request, id: randomUUID() });
        const authorize = (actor: string, plan: typeof uncertain.plan, checkOnly?: boolean) =>
          sites.service.assertExecutable(actor, plan, checkOnly);
        await scoped.site.queue(owner, uncertain.plan.id, await authorize(owner, uncertain.plan));
        const observed: unknown[] = [];
        const worker = new MySQLPublicationWorker(
          scoped.site,
          () => ({
            reconcile: async () => null,
            async deliver(plan, _artifact, gate) {
              await gate.remote("activating", "switch.activate", async () => {
                // The pool read uses another connection and cannot observe uncommitted intents.
                const rows =
                  await f.sql`SELECT operation,acknowledgedAt FROM panda_force_publication_effects WHERE jobId=${plan.id}`;
                observed.push(...rows);
                throw new Error("Remote response lost");
              });
              throw new Error("The unacknowledged call cannot publish");
            },
          }),
          authorize,
          () => {},
        );
        try {
          worker.wake();
          await worker.idle();
          expect(observed).toEqual([{ operation: "switch.activate", acknowledgedAt: null }]);
          const retained = await scoped.site.owned(owner, uncertain.plan.id);
          expect(retained.job).toMatchObject({ phase: "needsAttention", error: "deliveryFailed", receipt: null });
          expect(
            await f.sql`SELECT acknowledgedAt FROM panda_force_publication_effects WHERE jobId=${uncertain.plan.id}`,
          ).toEqual([{ acknowledgedAt: null }]);
        } finally {
          await worker.stop();
        }
        expect((await readdir(f.root)).some((name) => name.endsWith(".sqlite"))).toBe(false);
      } finally {
        await sites.stop();
      }
    } finally {
      await f.dispose();
    }
  },
  180000,
);
