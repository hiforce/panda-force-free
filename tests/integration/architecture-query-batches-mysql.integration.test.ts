import { expect, test, spyOn } from "bun:test";
import { randomUUID } from "node:crypto";
import { isolatedMySQLDatabase } from "../support/mysql-database.js";
import { resourceBuildFixture } from "../support/resource-build.js";
import { encodeResourceBuild, RESOURCE_FRAME_MAX } from "../../src/shared/builds/resource-frame.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlKnowledgeModule } from "../../src/server/database/modules/knowledge.js";
import { mysqlSearchModule } from "../../src/server/database/modules/search.js";
import { mysqlBuildsModule } from "../../src/server/database/modules/builds.js";
import { createMySQLKnowledgePersistence } from "../../src/server/knowledge/storage/mysql.js";
import { MySQLMetadataContext } from "../../src/server/knowledge/storage/mysql-context.js";
import { MySQLSearchJobs } from "../../src/server/search/storage/mysql-jobs.js";
import { MySQLSearchProjectPolicies } from "../../src/server/search/storage/mysql-project-policies.js";
import { DEFAULT_SEARCH_SETTINGS } from "../../src/shared/search/validation.js";
import { MySQLSiteBuildRepository } from "../../src/server/builds/mysql.js";
import { MySQLDocumentSession } from "../../src/server/documents/mysql-session.js";
import { MySQLNativeSamples } from "../../src/server/builds/native/mysql.js";
import type { NativeSampleBuild } from "../../src/shared/builds/native-samples.js";
import { MySQLProjectResourceRepository } from "../../src/server/builds/mysql-project-resource-repository.js";

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "native batched reads preserve review/owner ordering, multi-page readiness and resource recovery bounds",
  async () => {
    const f = await isolatedMySQLDatabase("archbatch");
    const getPolicy = spyOn(MySQLSearchProjectPolicies.prototype, "get");
    try {
      const schema = new MySQLSchemaConnection(f.sql);
      await new DatabaseRegistry()
        .register(mysqlKnowledgeModule)
        .register(mysqlSearchModule)
        .register(mysqlBuildsModule)
        .upgrade(schema);
      const knowledge = await createMySQLKnowledgePersistence(f.sql),
        task = await knowledge.ledger.create(
          {
            owner: "alice",
            project: "project",
            title: "Batch",
            signature: "batch-review",
            operationId: randomUUID(),
            requestHash: "a".repeat(64),
            inputDigest: "b".repeat(64),
            dialogueDigest: "c".repeat(64),
          },
          1,
        );
      for (const [id, revision, policy] of [
        ["old-policy", 1, 9],
        ["new-draft", 2, 1],
        ["new-policy", 2, 2],
      ] as const)
        await f.sql.unsafe(
          `INSERT INTO panda_force_knowledge_reviews(id,owner,project,taskId,taskRevision,policyRevision,
          inputDigest,dialogueDigest,draftDigest,state,token,leaseUntil,createdAt)
          VALUES(?,'alice','project',?,?,?,'input','dialogue','draft','passed','token',100,1)`,
          [id, task.id, revision, policy],
        );
      expect((await knowledge.reviews.latestFor("alice", [task.id, task.id])).map((row) => row.id)).toEqual([
        "new-policy",
      ]);
      expect(await knowledge.reviews.latestFor("other-owner", [task.id])).toEqual([]);
      expect(await knowledge.reviews.latestFor("alice", [])).toEqual([]);
      await expect(
        knowledge.reviews.latestFor(
          "alice",
          Array.from({ length: 51 }, (_, i) => `missing-${i}`),
        ),
      ).rejects.toMatchObject({ code: "invalidInput" });

      const db = new MySQLMetadataContext(f.sql, "search"),
        jobs = new MySQLSearchJobs(db),
        source = {
          id: "builtin",
          name: "Built-in search",
          kind: "local",
          connection: null,
          knowledge: null,
          enabled: true,
          revision: 1,
        },
        active = {
          text: { provider: "local", name: "a".repeat(64) },
          vector: null,
          source,
          sourceRevision: 1,
          settingsRevision: 1,
          analyzer: DEFAULT_SEARCH_SETTINGS.analyzer,
          embedding: null,
          textFingerprint: "fixture",
        };
      for (let i = 0; i < 70; i++) {
        const row = await jobs.configure(
          { source: "builtin", project: `project-${i}`, owner: "alice" },
          { ...DEFAULT_SEARCH_SETTINGS, enabled: true },
          0,
        );
        await db.execute("UPDATE panda_force_search_scopes SET state='ready',active=? WHERE `key`=?", [
          JSON.stringify({ ...active, invalidated: true }),
          row.key,
        ]);
      }
      const last = (await db.one<{ key: string }>(
        "SELECT `key` FROM panda_force_search_scopes ORDER BY `key` DESC LIMIT 1",
      ))!.key;
      getPolicy.mockClear();
      expect(await jobs.hasReadyIndex("builtin", 1)).toBeFalse();
      await db.execute("UPDATE panda_force_search_scopes SET active=? WHERE `key`=?", [JSON.stringify(active), last]);
      expect(await jobs.hasReadyIndex("builtin", 1)).toBeTrue();
      expect(await jobs.hasReadyIndex("other-source", 1)).toBeFalse();
      expect(await jobs.hasReadyIndex("builtin", 2)).toBeFalse();
      expect(getPolicy).not.toHaveBeenCalled();
      await db.execute("UPDATE panda_force_search_project_policies SET needsReview=1 WHERE `key`=?", [last]);
      expect(await jobs.hasReadyIndex("builtin", 1)).toBeFalse();
      await db.execute("UPDATE panda_force_search_project_policies SET needsReview=0,owner='bob' WHERE `key`=?", [
        last,
      ]);
      expect(await jobs.hasReadyIndex("builtin", 1)).toBeFalse();
      expect(await jobs.referencesUncertain()).toBeTrue();
      await db.execute("UPDATE panda_force_search_project_policies SET owner='alice' WHERE `key`=?", [last]);
      await db.execute("UPDATE panda_force_search_scopes SET active=? WHERE `key`=?", ["{damaged", last]);
      expect(await jobs.hasReadyIndex("builtin", 1)).toBeFalse();
      expect(
        (await db.one<{ state: string }>("SELECT state FROM panda_force_search_scopes WHERE `key`=?", [last]))?.state,
      ).toBe("queued");

      const builds = new MySQLSiteBuildRepository(f.sql),
        ids: string[] = [];
      for (let i = 0; i < 20; i++) {
        const id = randomUUID();
        ids.push(id);
        await builds.create(
          {
            id,
            spaceId: "space",
            engine: "hexo",
            title: "Recovery",
            locale: "en",
            url: "https://example.test",
            basePath: "/",
          },
          {
            protocol: 1,
            engine: "hexo",
            preset: "reader",
            site: { title: "Recovery", locale: "en", url: "https://example.test", basePath: "/" },
            documents: [],
            assets: [],
          },
          [],
        );
        await f.sql.unsafe(
          "INSERT INTO panda_force_site_build_resource_inputs(id,owner,reservedBytes) VALUES(?,'alice',100)",
          [id],
        );
        if (i < 17) await builds.update(id, { phase: "cancelled" });
      }
      const unavailable = (): never => {
          throw Error("Unexpected per-record query");
        },
        resources = new MySQLProjectResourceRepository(f.sql, {
          existing: unavailable,
          stored: unavailable,
          update: unavailable,
          insert: unavailable,
        });
      const pending = await resources.pending();
      expect(pending.map((row) => row.job.id)).toEqual(ids.slice(17));
      expect(pending[0]).toEqual({ job: await builds.get(ids[17]!), ready: false, reservedBytes: 100 });
      expect((await resources.cleanup()).map((row) => row.id)).toEqual(ids.slice(0, 16));
      await builds.resources.released(ids[0]!);
      expect((await resources.cleanup()).map((row) => row.id)).toEqual(ids.slice(1, 17));
    } finally {
      getPolicy.mockRestore();
      await f.close();
    }
  },
  180000,
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "native sample rows preserve reservation ownership, cancelled receipts and immutable build identity",
  async () => {
    const f = await isolatedMySQLDatabase("buildrows");
    try {
      await new DatabaseRegistry().register(mysqlBuildsModule).upgrade(new MySQLSchemaConnection(f.sql));
      let now = 100;
      const first = new MySQLNativeSamples(f.sql, () => now);
      const second = new MySQLNativeSamples(f.sql, () => now);
      const input: NativeSampleBuild = {
        id: randomUUID(),
        key: "sample",
        theme: { id: "fixture.theme", version: "1.0.0", digest: "b".repeat(64) },
        site: { title: "Sample", locale: "en", url: "https://example.test/", basePath: "/" },
        runnerVersion: "fixture",
        engineVersion: "fixture",
        engine: "hexo",
        inputHash: "a".repeat(64),
        phase: "queued",
        createdAt: now,
        updatedAt: now,
        error: null,
        connection: "ready",
        outputBytes: 0,
        fileCount: 0,
        artifactAvailable: false,
        image: null,
      };
      const reservations = await Promise.all([
        first.reserve("owner", "signature", input),
        second.reserve("owner", "signature", input),
      ]);
      expect(reservations.filter((item) => item.created)).toHaveLength(1);
      expect(reservations[0]!.value).toEqual(reservations[1]!.value);
      await expect(second.existing("other", input.id, "signature")).rejects.toMatchObject({ code: "notFound" });
      await expect(second.existing("owner", input.id, "changed")).rejects.toMatchObject({
        code: "idempotencyConflict",
      });
      expect(await first.active()).toEqual([]);
      now++;
      const changes = { phase: "cancelling" as const, inputHash: "changed", key: "other sample" };
      expect(await first.update(input.id, changes)).toEqual({ ...input, phase: "cancelling", updatedAt: now });
      await expect(second.accept(input.id, "wrong hash", 64)).rejects.toMatchObject({ code: "snapshotUnavailable" });
      now++;
      const cancelled = { ...input, phase: "cancelled", updatedAt: now };
      expect(await second.accept(input.id, input.inputHash, 64)).toEqual(cancelled);
      expect(await first.reservation(input.id)).toEqual({ job: cancelled, ready: true, reservedBytes: 64 });
      await expect(first.update(input.id, { phase: "running" })).rejects.toMatchObject({ code: "executorConflict" });
      await first.archive(input.id);
      expect(await second.latest("owner", input.key)).toBeNull();
      expect((await second.existing("owner", input.id, "signature"))?.job.phase).toBe("cancelled");
      await f.sql.unsafe("UPDATE panda_force_native_sample_runs SET sampleKey=? WHERE id=?", ["bad-row", input.id]);
      await expect(first.reservation(input.id)).rejects.toMatchObject({ code: "snapshotUnavailable" });
    } finally {
      await f.close();
    }
  },
  45_000,
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "a native project build rolls back its resource admission and cancellation receipts with a single connection",
  async () => {
    const f = await isolatedMySQLDatabase("resbuild", { max: 1 });
    try {
      await new DatabaseRegistry().register(mysqlBuildsModule).upgrade(new MySQLSchemaConnection(f.sql));
      await f.sql.unsafe("CREATE TABLE panda_force_document_mutex(id INT NOT NULL PRIMARY KEY) ENGINE=InnoDB");
      const documents = new MySQLDocumentSession(f.sql);
      const builds = new MySQLSiteBuildRepository(f.sql, (work) => documents.transactionConnection(work));
      const { request: payload, theme } = await resourceBuildFixture();
      const request = {
        id: randomUUID(),
        spaceId: "space",
        engine: "hexo" as const,
        title: "Native resource receipt",
        locale: "en",
        url: "https://example.test/",
        basePath: "/",
        nativeTheme: { id: theme.id, version: theme.version, digest: "a".repeat(64) },
      };
      const reserve = () => builds.resources.reserve("owner", request, payload, []);
      await f.sql.unsafe(
        "CREATE TRIGGER reject_reserve BEFORE INSERT ON panda_force_site_build_resource_inputs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture reserve receipt write'",
      );
      await expect(reserve()).rejects.toThrow("fixture reserve receipt write");
      expect(await builds.existing(request, "owner")).toBeNull();
      await f.sql.unsafe("DROP TRIGGER reject_reserve");

      const first = await reserve();
      expect(first.created).toBeTrue();
      expect(first.value.reservedBytes).toBe(RESOURCE_FRAME_MAX);
      expect(await reserve()).toEqual({ value: first.value, created: false });
      await expect(builds.resources.authorize("different owner", request.id)).rejects.toMatchObject({
        code: "notFound",
      });

      const bytes = encodeResourceBuild(payload).byteLength;
      await builds.update(request.id, { phase: "cancelling" });
      await f.sql.unsafe(
        "CREATE TRIGGER reject_accept BEFORE UPDATE ON panda_force_site_build_resource_inputs FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='fixture accept receipt write'",
      );
      await expect(builds.resources.accept(request.id, payload.digest, bytes)).rejects.toThrow(
        "fixture accept receipt write",
      );
      expect((await builds.get(request.id)).phase).toBe("cancelling");
      expect((await builds.resources.reservation(request.id)).ready).toBeFalse();
      await f.sql.unsafe("DROP TRIGGER reject_accept");
      expect((await builds.resources.accept(request.id, payload.digest, bytes)).phase).toBe("cancelled");
      expect(await builds.resources.reservation(request.id)).toMatchObject({ ready: true, reservedBytes: bytes });
      await builds.resources.released(request.id);
      expect((await builds.resources.reservation(request.id)).reservedBytes).toBe(0);
    } finally {
      await f.close();
    }
  },
  30000,
);
