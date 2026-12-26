import {
  memoryFixtureOrganizer,
  memoryFixturePolicy,
  runDueMemory,
  stageCompletedMemory,
} from "../support/memory-organization.js";
import { randomUUID } from "node:crypto";
import { test, expect } from "bun:test";
import { mkdtemp, rm, chmod } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";
import { isolatedMySQLDatabase, settlesBefore } from "../support/mysql-database.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlHarnessModule } from "../../src/server/database/modules/harness.js";
import { mysqlProjectsModule } from "../../src/server/database/modules/projects.js";
import { mysqlContentAccessModule } from "../../src/server/database/modules/content-access.js";
import { mysqlDataMigrationModule } from "../../src/server/database/modules/migrations.js";
import { MySQLHarnessMetadata } from "../../src/server/harness/storage/mysql.js";
import { MySQLProjectCatalog } from "../../src/server/projects/mysql-catalog.js";
import { MySQLContentAccessStore } from "../../src/server/content-access/storage/mysql.js";
import { ContentScopeAccess } from "../../src/server/content-access/access.js";
import { NativeMemoryJournal, type NativeMemoryJournalEvent } from "../../src/server/project-memory/native-journal.js";
import { nativeMemoryKind } from "../../src/server/project-memory/records.js";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { migrateHarnessSnapshot } from "../../src/server/harness/storage/migrate.js";
import { HarnessRegistry, type HarnessProfile } from "../../src/server/harness/registry.js";
import type { HarnessMetadata } from "../../src/server/harness/ports.js";
import { JsonlHarnessHistory } from "../../src/server/harness/storage/history.js";
import { save } from "../../src/server/harness/records.js";
import { createProjectMemory } from "../../src/server/project-memory/service.js";
import type { ModelReviewPort } from "../../src/server/project-memory/model-review.js";
const receiptProfile: HarnessProfile = {
  id: "receipt-fixture",
  name: "Receipt fixture",
  kind: "codex",
  deployment: "local",
  factory: {
    create() {
      throw Error("A registry write cannot launch an engine");
    },
  },
};
const receiptInput = {
  name: "Recovered runtime",
  profileId: receiptProfile.id,
  enabled: true,
  defaultModel: null,
  defaultEffort: null,
  access: "administrators" as const,
};
const receiptAdministrator = { owner: "receipt-admin", administrator: true };

for (const backend of ["SQLite", "MySQL"] as const) {
  test.skipIf(backend === "MySQL" && !process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
    `runtime creation receipt survives rollback, concurrent retries and reopen on ${backend}`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "panda-runtime-receipts-"));
      const path = join(root, "harness.sqlite");
      const mysql = backend === "MySQL" ? await isolatedMySQLDatabase("receipts", { max: 2 }) : undefined;
      const open = () => (mysql ? new MySQLHarnessMetadata(mysql.sql) : new SQLiteHarnessMetadata(path));
      let metadata = open();
      try {
        if (mysql)
          await new DatabaseRegistry().register(mysqlHarnessModule).upgrade(new MySQLSchemaConnection(mysql.sql));
        const registry = new HarnessRegistry(metadata, [receiptProfile]);
        await registry.initialize();
        const operationId = randomUUID();
        const refusing: HarnessMetadata = {
          read: metadata.read.bind(metadata),
          list: metadata.list.bind(metadata),
          close() {},
          transaction: (work) =>
            metadata.transaction((tx) =>
              work({
                ...tx,
                put: (record, expected) => {
                  if (record.kind === "runtime-creation") throw Error("receipt write refused");
                  return tx.put(record, expected);
                },
              }),
            ),
        };
        await expect(
          new HarnessRegistry(refusing, [receiptProfile]).create(receiptAdministrator, receiptInput, operationId),
        ).rejects.toThrow("receipt write refused");
        expect((await registry.catalog(receiptAdministrator)).revision).toBe(1);
        expect(await metadata.list("runtime-creation")).toEqual([]);
        const [first, retry] = await Promise.all([
          registry.create(receiptAdministrator, receiptInput, operationId),
          new HarnessRegistry(metadata, [receiptProfile]).create(
            receiptAdministrator,
            { ...receiptInput, name: "  Recovered runtime  ", botEnabled: true, makeDefault: false },
            operationId.toUpperCase(),
          ),
        ]);
        expect(retry.receipt).toEqual(first.receipt);
        expect(retry.catalog.revision).toBe(2);
        expect(retry.catalog.runtimes).toHaveLength(2);
        expect(await metadata.list("runtime-creation")).toHaveLength(1);
        await expect(
          registry.create(receiptAdministrator, { ...receiptInput, name: "Different runtime" }, operationId),
        ).rejects.toMatchObject({ code: "creationRequestConflict" });
        await expect(
          registry.create({ ...receiptAdministrator, administrator: false }, receiptInput, operationId),
        ).rejects.toMatchObject({ code: "forbidden" });

        await metadata.close();
        metadata = open();
        const reopened = new HarnessRegistry(metadata, [receiptProfile]);
        const original = first.receipt;
        await reopened.remove(receiptAdministrator, original.runtimeId, original.revision);
        const replay = await reopened.create(receiptAdministrator, receiptInput, operationId);
        expect(replay.receipt).toEqual(original);
        expect(replay.catalog.revision).toBe(3);
        expect(replay.catalog.runtimes.map(({ id }) => id)).toEqual([receiptProfile.id]);
        const secondOwner = { owner: "second-admin", administrator: true };
        expect((await reopened.create(secondOwner, receiptInput, operationId)).receipt.runtimeId).not.toBe(
          original.runtimeId,
        );
        expect(await metadata.list("runtime-creation", receiptAdministrator.owner)).toHaveLength(1);
      } finally {
        await metadata.close();
        await mysql?.close();
        await rm(root, { force: true, recursive: true });
      }
    },
  );
}

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "runtime creation receipt survives SQLite to MySQL migration",
  async () => {
    const mysql = await isolatedMySQLDatabase("receipts");
    const root = await mkdtemp(join(tmpdir(), "panda-runtime-receipts-migration-"));
    const path = join(root, "source.sqlite");
    try {
      const schema = new DatabaseRegistry().register(mysqlDataMigrationModule).register(mysqlHarnessModule);
      await schema.upgrade(new MySQLSchemaConnection(mysql.sql));
      const source = new SQLiteHarnessMetadata(path);
      const operationId = randomUUID();
      const created = await (async () => {
        try {
          const registry = new HarnessRegistry(source, [receiptProfile]);
          await registry.initialize();
          return await registry.create(receiptAdministrator, receiptInput, operationId);
        } finally {
          await source.close();
        }
      })();
      const snapshot = join(root, "snapshot.sqlite");
      const db = new Database(path, { readonly: true });
      try {
        db.query("VACUUM INTO ?").run(snapshot);
      } finally {
        db.close();
      }
      await chmod(snapshot, 0o400);
      await migrateHarnessSnapshot({ sql: mysql.sql, snapshotPath: snapshot, migrationId: "runtime-receipt-import" });
      const target = new MySQLHarnessMetadata(mysql.sql);
      const recovered = await new HarnessRegistry(target, [receiptProfile]).create(
        receiptAdministrator,
        receiptInput,
        operationId,
      );
      expect(recovered.receipt).toEqual(created.receipt);
      expect(recovered.catalog.revision).toBe(created.catalog.revision);
      expect(recovered.catalog.runtimes).toHaveLength(2);
      expect(await target.list("runtime-creation", receiptAdministrator.owner)).toHaveLength(1);
    } finally {
      await mysql.close();
      await rm(root, { force: true, recursive: true });
    }
  },
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "Harness metadata migrates without transcript copies, fences concurrent revisions and keeps defaults after reopen",
  async () => {
    const fixture = await isolatedMySQLDatabase("harness"),
      root = await mkdtemp(join(tmpdir(), "panda-harness-mysql-")),
      path = join(root, "source.sqlite");
    const source = new SQLiteHarnessMetadata(path);
    try {
      const schema = new DatabaseRegistry().register(mysqlDataMigrationModule).register(mysqlHarnessModule);
      await schema.upgrade(new MySQLSchemaConnection(fixture.sql));
      await source.transaction(async (tx) => {
        await tx.put(
          {
            id: "sample",
            kind: "conversation",
            owner: "one",
            revision: 1,
            updatedAt: 1,
            data: JSON.stringify({ historyBytes: 900, bindings: [] }),
          },
          null,
        );
      });
      await source.close();
      const snapshot = join(root, "snapshot.sqlite"),
        db = new Database(path, { readonly: true });
      try {
        db.query("VACUUM INTO ?").run(snapshot);
      } finally {
        db.close();
      }
      await chmod(snapshot, 0o400);
      await migrateHarnessSnapshot({ sql: fixture.sql, snapshotPath: snapshot, migrationId: "harness-import" });
      const a = new MySQLHarnessMetadata(fixture.sql),
        b = new MySQLHarnessMetadata(fixture.sql);
      expect(JSON.parse((await a.read("sample"))!.data).historyBytes).toBe(900);
      expect(await a.list("conversation", "two")).toEqual([]);
      const both = Promise.withResolvers<void>();
      let locked = 0;
      await Promise.all(
        [a, b].map((store, index) =>
          store.transaction(async (tx) => {
            const id = "independent-" + index;
            await tx.put({ id, owner: id, kind: "audit", revision: 1, updatedAt: 1, data: "{}" }, null);
            if (++locked === 2) both.resolve();
            await Promise.race([
              both.promise,
              Bun.sleep(2000).then(() => {
                throw Error("Independent writes serialized");
              }),
            ]);
            await tx.remove(id, 1);
          }),
        ),
      );

      await Promise.all(
        [a, b].map((store, index) =>
          store.transaction(async (tx) => {
            if ((await tx.list("singleton", "bucket")).length) return;
            await Bun.sleep(20);
            await tx.put(
              { id: "singleton-" + index, owner: "bucket", kind: "singleton", revision: 1, updatedAt: 1, data: "{}" },
              null,
            );
          }),
        ),
      );
      const single = await a.list("singleton", "bucket");
      expect(single).toHaveLength(1);
      await a.transaction((tx) => tx.remove(single[0].id, 1));
      const changes = await Promise.allSettled(
        [a, b].map((store) =>
          store.transaction(async (tx) => {
            const row = (await tx.get("sample"))!;
            await Bun.sleep(15);
            await tx.put({ ...row, revision: 2 }, 1);
          }),
        ),
      );
      expect(changes.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(changes.filter((result) => result.status === "rejected")).toHaveLength(1);
      const history = new JsonlHarnessHistory(join(root, "memory-history"));
      const memory = createProjectMemory({
        metadata: a,
        history,
        authorize: async () => {},
        models: memoryFixtureOrganizer,
      });
      const sourceId = randomUUID();
      const messageId = randomUUID(),
        runId = randomUUID();
      const text = "Project convention [release]: artifact retention = 30 days";
      const historyBytes = await history.append("one", sourceId, 0, [
        {
          type: "message",
          seq: 1,
          message: {
            id: messageId,
            seq: 1,
            role: "user",
            text,
            runId,
            runtimeId: "codex",
            model: null,
            attachments: [],
            status: "complete",
            createdAt: Date.now(),
          },
        },
        {
          type: "message",
          seq: 2,
          message: {
            id: randomUUID(),
            seq: 2,
            role: "assistant",
            text: "",
            runId: randomUUID(),
            runtimeId: "codex",
            model: null,
            attachments: [],
            status: "running",
            createdAt: Date.now(),
          },
        },
      ]);
      const conversation = {
        id: sourceId,
        owner: "one",
        projectId: "atlas",
        revision: 0,
        cwd: root,
        archivedAt: null,
        historyBytes,
        lastSeq: 2,
      };
      await memory.policies.configure("one", "atlas", {
        revision: 0,
        write: true,
        recall: true,
        model: memoryFixturePolicy,
      });
      await a.transaction(async (tx) => {
        await save(tx, "conversation:" + sourceId, "conversation", "one", conversation);
        await stageCompletedMemory(tx, memory, conversation, { id: messageId, runId, seq: 1 });
      });
      await runDueMemory(a, memory);
      const entries = await memory.catalog("one", "atlas");
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ state: "active", value: "30 days", sources: [{ messageId }] });
      expect(await memory.catalog("two", "atlas")).toEqual([]);
      const terrain = await createProjectMemory({ metadata: b, history, authorize: async () => {} }).terrain(
        "one",
        "atlas",
      );
      expect(terrain.places).toEqual([{ slot: 0, entry: entries[0] }]);
      expect(await memory.terrain("two", "atlas", terrain.topic!, terrain.plate!)).toMatchObject({
        topics: [],
        places: [],
        plates: [],
      });
      expect(await memory.terrain("one", "different-project")).toMatchObject({ topics: [], places: [] });
      expect(await memory.sourceHistory.sourceMessage("one", "atlas", sourceId, messageId)).toEqual({ text });
      expect(await memory.sourceHistory.sourceLocation("one", "atlas", sourceId, messageId)).toMatchObject({
        message: { id: messageId, text, sequence: 1 },
      });
      await expect(memory.sourceHistory.sourceLocation("two", "atlas", sourceId, messageId)).rejects.toMatchObject({
        status: 404,
      });
      await expect(memory.sourceHistory.sourceLocation("one", "atlas", sourceId, randomUUID())).rejects.toMatchObject({
        status: 404,
      });
      await expect(
        memory.sourceHistory.sourceMessage("one", "different-project", sourceId, messageId),
      ).rejects.toMatchObject({
        status: 404,
      });
      const archive = await memory.archives.exportArchive("one", "atlas");
      const preview = await memory.archives.archiveImport("one", "copy", archive, undefined, async () => {});
      if (!("token" in preview)) throw Error("Missing archive preview");
      const another = createProjectMemory({ metadata: b, history, authorize: async () => {} });
      const imports = await Promise.all(
        [memory, another].map((worker) =>
          worker.archives.archiveImport("one", "copy", archive, preview.token, async () => {}),
        ),
      );
      expect(imports[0]).toEqual(imports[1]);
      expect(await another.catalog("one", "copy")).toMatchObject([{ value: "30 days", packages: [archive.packageId] }]);
      await expect(
        memory.archives.archiveImport("two", "copy", archive, undefined, async () => {}),
      ).rejects.toMatchObject({
        status: 403,
      });
      await another.archives.withdrawArchive("one", "copy", archive.packageId);
      expect(await memory.catalog("one", "copy")).toEqual([]);
      await expect(
        memory.archives.archiveImport("one", "copy", archive, preview.token, async () => {}),
      ).rejects.toMatchObject({
        status: 409,
      });
      await b.transaction(async (tx) => {
        await save(tx, "conversation:" + sourceId, "conversation", "one", { ...conversation, archivedAt: Date.now() });
        await memory.sourceChanges.retract(tx, conversation);
      });
      expect(await memory.catalog("one", "atlas")).toEqual([]);
      expect(await memory.terrain("one", "atlas", terrain.topic!, terrain.plate!)).toMatchObject({
        topics: [],
        places: [],
        plates: [],
      });
      await expect(memory.sourceHistory.sourceMessage("one", "atlas", sourceId, messageId)).rejects.toMatchObject({
        status: 404,
      });
      await memory.organization.processPending();
      expect(await a.list("project-memory-evidence")).toEqual([]);
      const modelId = randomUUID();
      const modelMessageId = randomUUID();
      const modelText = "The release artifact stays available for one month.";
      const modelRunId = randomUUID();
      const modelBytes = await history.append("one", modelId, 0, [
        {
          type: "message",
          seq: 1,
          message: {
            id: modelMessageId,
            seq: 1,
            role: "user",
            text: modelText,
            runId: modelRunId,
            runtimeId: "codex",
            model: null,
            attachments: [],
            status: "complete",
            createdAt: Date.now(),
          },
        },
      ]);
      const modelConversation = { ...conversation, id: modelId, historyBytes: modelBytes };
      let now = Date.now(),
        modelCalls = 0;
      const models: ModelReviewPort = {
        resolve: async (_owner, selection) => selection,
        async review() {
          throw Error("Retired reviewer was invoked.");
        },
        async organize(_owner, _selection, context) {
          modelCalls++;
          expect(context.sources[0]?.user).toBe(modelText);
          return [];
        },
      };
      const modelWorker = (metadata: MySQLHarnessMetadata) =>
        createProjectMemory({ metadata, history, authorize: async () => {}, now: () => now, models });
      const worker = modelWorker(a);
      await worker.policies.configure("one", "atlas", {
        revision: 1,
        write: true,
        recall: true,
        model: { enabled: true, selection: { runtimeId: "codex", model: "fixture", effort: "low" } },
      });
      await a.transaction(async (tx) => {
        await save(tx, "conversation:" + modelId, "conversation", "one", modelConversation);
        await stageCompletedMemory(tx, worker, modelConversation, { id: modelMessageId, runId: modelRunId, seq: 1 });
      });
      now += 301_000;
      await Promise.all([worker.organization.processPending(), modelWorker(b).organization.processPending()]);
      expect(modelCalls).toBe(1);
      expect((await worker.organization.contributions(modelConversation)).pending).toBe(0);
      await b.transaction((tx) =>
        worker.sourceChanges.configureSource(tx, modelConversation, {
          revision: 0,
          write: null,
          recall: null,
          revoke: true,
        }),
      );
      expect(await modelWorker(b).organization.modelReviews("one", "atlas")).toEqual([]);
      await worker.organization.processPending();
      expect(await a.list("project-memory-model-review")).toEqual([]);
      const profiles = [
        {
          id: "codex",
          name: "Codex",
          kind: "codex" as const,
          deployment: "local" as const,
          factory: {
            create: async () => {
              throw Error("notUsed");
            },
          },
        },
      ];
      const registry = new HarnessRegistry(a, profiles);
      await registry.initialize();
      const administrator = { owner: "one", administrator: true },
        catalog = await registry.catalog(administrator),
        runtime = catalog.runtimes[0]!;
      await registry.configure(administrator, { ...runtime, name: "Renamed", makeDefault: true });
      const reopened = new HarnessRegistry(b, profiles);
      await reopened.initialize();
      expect((await reopened.catalog(administrator)).runtimes[0]!.name).toBe("Renamed");
      expect(await schema.inspect(new MySQLSchemaConnection(fixture.sql))).toEqual([]);
    } finally {
      await fixture.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  60000,
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "MySQL max=2 small pool avoids cross-domain transaction starvation and enforces native memory revocation",
  async () => {
    const fixture = await isolatedMySQLDatabase("smallpool", { max: 2 });
    const root = await mkdtemp(join(tmpdir(), "panda-mysql-smallpool-"));
    try {
      const schema = new DatabaseRegistry()
        .register(mysqlHarnessModule)
        .register(mysqlProjectsModule)
        .register(mysqlContentAccessModule);
      await schema.upgrade(new MySQLSchemaConnection(fixture.sql));
      const harness = new MySQLHarnessMetadata(fixture.sql);
      const catalog = new MySQLProjectCatalog(fixture.sql, {
        readConnection: (read) => harness.readConnection(read),
      });
      const adminOwner = "a".repeat(64);
      const memberOwner = "b".repeat(64);
      const accessStore = new MySQLContentAccessStore(catalog);
      const access = new ContentScopeAccess(
        { mode: "private", administrators: new Set([adminOwner]) },
        accessStore,
        () => null,
      );
      let now = Date.now();
      const history = new JsonlHarnessHistory(join(root, "history"), () => now);
      const authorizeProject = async (owner: string, project: string, action: "read" | "contribute" = "read") => {
        if (project !== "personal") await catalog.project(project);
        await access.require(owner, project, action);
      };
      const snapshot = await catalog.save({ code: "atlas", name: "Atlas", description: "Small pool test" }, 0);
      const projectId = snapshot.projects[0]!.id;
      const grants0 = await accessStore.grants(projectId);
      await accessStore.set(adminOwner, projectId, memberOwner, "contributor", grants0.revision, now);

      const managedId = randomUUID();
      const recallId = randomUUID();
      const nativeId = "native-smallpool-thread";
      await catalog.bindSession(projectId, { id: "harness:" + managedId, name: "Managed", cwd: root });
      await catalog.bindSession(projectId, { id: "harness:" + recallId, name: "Recall", cwd: root });
      await catalog.bindSession(projectId, { id: nativeId, name: "Native", cwd: root });

      const memory = createProjectMemory({
        metadata: harness,
        history,
        authorize: async (source, action) => {
          if (!source.projectId) throw new Error("missingProject");
          await authorizeProject(source.owner, source.projectId, action);
        },
        now: () => now,
        assignment: (id) => catalog.sessionMembership("harness:" + id),
        models: memoryFixtureOrganizer,
        legacyMembership: (id) => catalog.sessionMembership(id),
        authorizeProject,
      });
      await memory.policies.configure(memberOwner, projectId, {
        revision: 0,
        write: true,
        recall: true,
        model: memoryFixturePolicy,
      });

      const text = "Project convention [release]: archive interval = weekly";
      const messageId = randomUUID();
      const runId = randomUUID();
      const historyBytes = await history.append(memberOwner, managedId, 0, [
        {
          type: "message",
          seq: 1,
          message: {
            id: messageId,
            seq: 1,
            role: "user",
            text,
            runId,
            runtimeId: "codex",
            model: null,
            attachments: [],
            status: "complete",
            createdAt: now,
          },
        },
      ]);
      const conversation = {
        id: managedId,
        owner: memberOwner,
        projectId,
        revision: 0,
        cwd: root,
        archivedAt: null,
        historyBytes,
        lastSeq: 1,
      };
      await harness.transaction(async (tx) => {
        expect(catalog.inTransaction).toBe(false);
        await save(tx, "conversation:" + managedId, "conversation", memberOwner, conversation);
        await stageCompletedMemory(tx, memory, conversation, { id: messageId, runId, seq: 1 });
      });
      await runDueMemory(harness, memory);

      const recallConversation = { ...conversation, id: recallId, historyBytes: 0, lastSeq: 0 };
      // Two concurrent harness transactions on a max=2 pool performing cross-domain membership + authorization reads
      // must both complete cleanly without starving the pool.
      const concurrent = await settlesBefore(
        Promise.all([
          harness.transaction(async (tx) => {
            await Bun.sleep(25);
            return memory.retrieval.recall(tx, recallConversation, "What is the release archive interval?", []);
          }),
          harness.transaction(async (tx) => {
            await Bun.sleep(25);
            return memory.retrieval.recall(tx, recallConversation, "What is the release archive interval?", []);
          }),
        ]),
        3000,
      );
      expect(concurrent).not.toBe("waiting");
      if (concurrent !== "waiting") {
        expect(concurrent[0]).toHaveLength(1);
        expect(concurrent[1]).toHaveLength(1);
      }

      // Native memory revocation + pending purge + re-authorization on MySQL max=2.
      const audits: NativeMemoryJournalEvent[] = [];
      let journal = new NativeMemoryJournal(
        harness,
        history,
        memory,
        () => now,
        (event) => audits.push(event),
      );
      const destination = { owner: memberOwner, projectId, id: nativeId, cwd: root };
      await journal.configure(destination, 0, true);
      now++;
      journal.observe({ method: "turn/started", params: { threadId: nativeId, turn: { id: "t1" } } });
      now++;
      journal.observe({
        method: "item/completed",
        params: {
          threadId: nativeId,
          turnId: "t1",
          item: {
            id: "i1",
            type: "userMessage",
            content: [{ type: "text", text: "Project convention: pending before revoke = alpha" }],
          },
        },
      });
      await journal.close();

      // Downgrade member from contributor to reader while session membership stays intact.
      const grants1 = await accessStore.grants(projectId);
      await accessStore.set(adminOwner, projectId, memberOwner, "reader", grants1.revision, ++now);
      journal = new NativeMemoryJournal(
        harness,
        history,
        memory,
        () => now,
        (event) => audits.push(event),
      );
      now++;
      journal.observe({
        method: "item/completed",
        params: {
          threadId: nativeId,
          turnId: "t1",
          item: {
            id: "i2",
            type: "userMessage",
            content: [{ type: "text", text: "Project convention: revoked body = beta" }],
          },
        },
      });
      await journal.close();
      const rowsAfterDowngrade = await harness.list(nativeMemoryKind, memberOwner);
      expect(rowsAfterDowngrade.some((row) => row.data.includes("pending before revoke"))).toBe(false);
      expect(rowsAfterDowngrade.some((row) => row.data.includes("revoked body"))).toBe(false);
      expect(audits.some((event) => event.kind === "authorizationDenied" && event.clearedPending)).toBe(true);
      expect(JSON.stringify(audits)).not.toContain("revoked body");

      // Block member completely and verify recall inside transaction returns empty.
      const grants2 = await accessStore.grants(projectId);
      await accessStore.set(adminOwner, projectId, memberOwner, "blocked", grants2.revision, ++now);
      const blockedRecall = await settlesBefore(
        harness.transaction((tx) =>
          memory.retrieval.recall(tx, recallConversation, "What is the release archive interval?", []),
        ),
        3000,
      );
      expect(blockedRecall).toEqual([]);

      // Restore contributor access and verify native memory collection recovers.
      const grants3 = await accessStore.grants(projectId);
      await accessStore.set(adminOwner, projectId, memberOwner, "contributor", grants3.revision, ++now);
      journal = new NativeMemoryJournal(
        harness,
        history,
        memory,
        () => now,
        (event) => audits.push(event),
      );
      now++;
      journal.observe({ method: "turn/started", params: { threadId: nativeId, turn: { id: "t2" } } });
      now++;
      journal.observe({
        method: "turn/completed",
        params: {
          threadId: nativeId,
          turn: {
            id: "t2",
            status: "completed",
            items: [
              {
                id: "i3",
                type: "userMessage",
                content: [{ type: "text", text: "Project convention: restored cadence = daily" }],
              },
            ],
          } as { id: string },
        },
      });
      await journal.close();
      await runDueMemory(harness, memory);
      let finalEntries = await memory.catalog(memberOwner, projectId);
      for (let i = 0; i < 80 && finalEntries.length < 2; i++) {
        await Bun.sleep(25);
        finalEntries = await memory.catalog(memberOwner, projectId);
      }
      expect(finalEntries.map(({ key }) => key).sort()).toEqual(["archive-interval", "restored-cadence"]);
      await memory.close();
    } finally {
      await fixture.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  30000,
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "security policy changes serialize across workers with two MySQL connections",
  async () => {
    const { SecurityPolicy } = await import("../../src/server/security/control/policy.js");
    const db = await isolatedMySQLDatabase("security", { max: 2 });
    try {
      await new DatabaseRegistry().register(mysqlHarnessModule).upgrade(new MySQLSchemaConnection(db.sql));
      const create = () => new SecurityPolicy(new MySQLHarnessMetadata(db.sql));
      const actor = { actor: "operator", session: "session", address: "127.0.0.1" };
      const results = await Promise.allSettled(
        [create(), create()].map((policy) =>
          policy.change(0, { action: "pause", target: { scope: "global", id: "all" } }, actor),
        ),
      );
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await create().snapshot()).toMatchObject({ revision: 1, paused: [{ scope: "global", id: "all" }] });
    } finally {
      await db.close();
    }
  },
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "Shared spending budget reserves atomically and accepts a late receipt once",
  async () => {
    const { SpendingLedger } = await import("../../src/server/security/spending/ledger.js");
    const db = await isolatedMySQLDatabase("spending", { max: 2 });
    try {
      await new DatabaseRegistry().register(mysqlHarnessModule).upgrade(new MySQLSchemaConnection(db.sql));
      const create = () => new SpendingLedger(new MySQLHarnessMetadata(db.sql));
      const rule = {
        scope: "account",
        id: "shared",
        period: "day",
        metric: "cost",
        currency: "CNY",
        limit: 100000000,
        enforce: true,
        email: false,
      };
      await create().change({ action: "budget", rule }, 0, "operator", "en");
      const reserve = (n: number) =>
        create().begin({ owner: "member" }, ["shared"], "task", { cost: n * 1000000, currency: "CNY" });
      await create().finish(await reserve(82), "done", { cost: 82000000, currency: "CNY" });
      await reserve(12);
      const results = await Promise.allSettled([reserve(4), reserve(4)]);
      const ids = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      expect(ids).toHaveLength(1);
      await create().finish(ids[0]!, "uncertain");
      const settle = () => create().finish(ids[0]!, "done", { cost: 2500000, currency: "CNY" });
      expect((await Promise.all([settle(), settle()])).sort()).toEqual([false, true]);
      expect((await create().overview()).rules[0]).toMatchObject({ used: 84500000, held: 12000000 });
    } finally {
      await db.close();
    }
  },
);
