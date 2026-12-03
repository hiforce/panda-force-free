import { test, expect } from "bun:test";
import { SQL } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlKnowledgeModule } from "../../src/server/database/modules/knowledge.js";
import { mysqlSearchModule } from "../../src/server/database/modules/search.js";
import { mysqlDataMigrationModule } from "../../src/server/database/modules/migrations.js";
import { KnowledgeGenerationQueue } from "../../src/server/knowledge/storage/generation-queue.js";
import { KnowledgeGenerationPolicies } from "../../src/server/knowledge/storage/generation-policies.js";
import { openKnowledgeDatabase } from "../../src/server/knowledge/storage/database.js";
import { openSearchDatabase } from "../../src/server/search/storage/database.js";
import { knowledgeTaskLedger } from "../../src/server/knowledge/storage/ledger.js";
import { migrateKnowledgeSnapshot } from "../../src/server/knowledge/storage/mysql-migration.js";
import { migrateSearchSnapshot } from "../../src/server/search/storage/mysql-migration.js";
import { createKnowledgeFeature } from "../../src/server/knowledge/integration/feature.js";
import { createSearchFeature } from "../../src/server/search/integration/feature.js";
import { createMySQLSearchPersistence } from "../../src/server/search/storage/mysql.js";
import { defaultGenerationPolicy } from "../../src/shared/knowledge/generation.js";
import { createMySQLKnowledgePersistence } from "../../src/server/knowledge/storage/mysql.js";
import { MySQLMetadataContext } from "../../src/server/knowledge/storage/mysql-context.js";
import { MySQLSearchSourceRegistry } from "../../src/server/search/storage/mysql-registry.js";
import { MySQLSearchAudits } from "../../src/server/search/storage/mysql-audits.js";
import { MySQLSearchJobs } from "../../src/server/search/storage/mysql-jobs.js";
import { MySQLSearchIndexResources } from "../../src/server/search/storage/mysql-resources.js";
import { mysqlResourceActivationAllowed } from "../../src/server/search/storage/mysql-resource-references.js";
import { mysqlReadReferenceBarrier } from "../../src/server/search/storage/mysql-reference-barrier.js";
import { MySQLSearchResourceScans } from "../../src/server/search/storage/mysql-resource-scans.js";
import { SearchResourceScans } from "../../src/server/search/storage/resource-scans.js";
import { DEFAULT_SEARCH_SETTINGS } from "../../src/shared/search/validation.js";
import { isolatedMySQLDatabase } from "../support/mysql-database.js";
const guarded = test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE);
const submission = (owner = "owner-a", operationId = randomUUID()) => ({
  owner,
  project: "personal",
  title: "Owned task",
  operationId,
  requestHash: "a".repeat(64),
  signature: randomUUID(),
  inputDigest: "b".repeat(64),
  dialogueDigest: "c".repeat(64),
});
guarded("knowledge task pages preserve the owner and captured row sequence across MySQL reads", async () => {
  const fixture = await isolatedMySQLDatabase("knowpage");
  try {
    await new DatabaseRegistry().register(mysqlKnowledgeModule).upgrade(new MySQLSchemaConnection(fixture.sql));
    const { ledger } = await createMySQLKnowledgePersistence(fixture.sql);
    const oldest = await ledger.create(submission(), 10);
    const newest = await ledger.create(submission(), 20);
    const first = await ledger.page(newest.owner, newest.project, undefined, 1);
    expect(first.tasks).toEqual([newest]);
    expect(first.next).not.toBeNull();

    const backdated = await ledger.create(submission(), 15);
    const next = await ledger.page(newest.owner, newest.project, first.next!, 1);
    expect(next).toEqual({ tasks: [oldest], next: null });
    expect(await ledger.list(newest.owner, newest.project, 3)).toEqual([newest, backdated, oldest]);

    await expect(ledger.page("other-owner", newest.project, first.next!, 1)).rejects.toMatchObject({
      code: "conflict",
    });
    await expect(ledger.page(newest.owner, newest.project, undefined, 0)).rejects.toMatchObject({
      code: "invalidInput",
    });
  } finally {
    await fixture.close();
  }
});

guarded(
  "knowledge snapshots preserve relational history, replay/owner fences, guarded rollback, independent review and native leases",
  async () => {
    const fixture = await isolatedMySQLDatabase("knowledge"),
      root = await mkdtemp(join(tmpdir(), "knowledge-mysql-"));
    try {
      const path = join(root, "knowledge.sqlite"),
        source = openKnowledgeDatabase(path),
        sqlite = knowledgeTaskLedger(source),
        input = submission(),
        saved = sqlite.create(input, 100);
      const completedInput = submission("catalog-owner"),
        completed = sqlite.create(completedInput, 1),
        execution = sqlite.claim(2, 1000)!;
      const completedScope = sqlite.bind(execution.lease, { sessionId: "catalog-session", runId: "catalog-run" }, 2);
      sqlite.draft(completedScope, "d".repeat(64), 3);
      sqlite.admit(completed.owner, completed.id, 1, "e".repeat(64), 4);
      const receipt = { id: "k-approved", version: "f".repeat(64), commit: "1".repeat(40) },
        projection = {
          schema: 1 as const,
          id: receipt.id,
          version: receipt.version,
          taskId: completed.id,
          sourceCommit: "2".repeat(40),
          recordBlob: "3".repeat(40),
          markdownBlob: "4".repeat(40),
          sources: [{ id: "source-one", version: "saved-one", blob: "5".repeat(40) }],
        };
      sqlite.complete(completed.owner, completed.id, "e".repeat(64), receipt, 5, projection);
      const later = sqlite.create(submission(completed.owner), 6);
      const laterLease = sqlite.claim(7, 1000)!;
      expect(laterLease.task.id).toBe(later.id);
      const laterScope = sqlite.bind(laterLease.lease, { sessionId: "catalog-session-2", runId: "catalog-run-2" }, 7);
      sqlite.draft(laterScope, "d".repeat(64), 8);
      sqlite.admit(later.owner, later.id, 1, "e".repeat(64), 9);
      const laterReceipt = { ...receipt, id: "k-later" };
      sqlite.complete(later.owner, later.id, "e".repeat(64), laterReceipt, 10, {
        ...projection,
        id: laterReceipt.id,
        taskId: later.id,
      });
      source.close();
      const registry = new DatabaseRegistry().register(mysqlDataMigrationModule).register(mysqlKnowledgeModule),
        schema = new MySQLSchemaConnection(fixture.sql);
      await registry.upgrade(schema);
      await migrateKnowledgeSnapshot({ sql: fixture.sql, snapshotPath: path, migrationId: "knowledge-v1" });
      await migrateKnowledgeSnapshot({ sql: fixture.sql, snapshotPath: path, migrationId: "knowledge-v1" });
      const first = await createMySQLKnowledgePersistence(fixture.sql),
        second = await createMySQLKnowledgePersistence(fixture.sql);
      expect(await first.ledger.get(input.owner, saved.id)).toEqual(saved);
      const approved = await first.catalog.lookup(completed.owner, "personal", [
        completed.id,
        randomUUID(),
        completed.id,
      ]);
      expect(approved.entries).toHaveLength(1);
      expect(approved.entries[0]!.projection).toEqual(projection);
      expect((await first.catalog.lookup("another-owner", "personal", [completed.id])).entries).toEqual([]);
      expect(await first.catalog.save(approved.entries[0]!, projection)).toBe(true);
      const requestedOrder = [completed.id, later.id].sort().reverse();
      const mixed = await first.catalog.lookup(completed.owner, "personal", [
        requestedOrder[0],
        randomUUID(),
        requestedOrder[1],
        requestedOrder[0],
      ]);
      expect(mixed.entries.map((entry) => entry.taskId)).toEqual(requestedOrder);
      expect((await first.catalog.list(completed.owner, "personal")).entries).toHaveLength(2);
      await expect(second.ledger.get("other-owner", saved.id)).rejects.toMatchObject({ code: "notFound" });
      expect((await second.ledger.create(input, 101)).id).toBe(saved.id);
      await expect(first.ledger.create({ ...input, requestHash: "d".repeat(64) }, 102)).rejects.toMatchObject({
        code: "conflict",
      });
      const cancelled = submission();
      await expect(
        first.ledger.create(cancelled, 103, async () => {
          await Promise.resolve();
          throw Error("guard-rejected");
        }),
      ).rejects.toThrow("guard-rejected");
      expect(await first.ledger.submission(cancelled.owner, cancelled.operationId, cancelled.requestHash)).toBeNull();
      const concurrent = submission("owner-b");
      const pair = await Promise.all([first.ledger.create(concurrent, 104), second.ledger.create(concurrent, 105)]);
      expect(pair[0].id).toBe(pair[1].id);
      const page = await first.ledger.page(input.owner, input.project, undefined, 1);
      expect(page.tasks[0]!.id).toBe(saved.id);
      const claimed = await first.ledger.claim(110, 50);
      expect(claimed).not.toBeNull();
      const scope = await first.ledger.bind(claimed!.lease, { sessionId: "session", runId: "run" }, 111);
      await first.ledger.draft(scope, "e".repeat(64), 112);
      await first.reviews.configure(input.owner, input.project, true, 0, 113);
      const reviewed = await first.reviews.claim(114);
      expect(reviewed!.task.id).toBe(saved.id);
      const review = await first.reviews.bind(
        reviewed!.review,
        { sessionId: "review-session", runId: "review-run" },
        115,
      );
      await first.reviews.finish(review, "f".repeat(64), true, 116);
      await first.reviews.configure(input.owner, input.project, false, 1, 117);
      await expect(second.reviews.admit(review, "f".repeat(64), "a".repeat(64), 118)).rejects.toMatchObject({
        code: "conflict",
      });
      await first.ledger.cancel(input.owner, saved.id, 119);
      await expect(first.ledger.assertLease(claimed!.lease, 120)).rejects.toMatchObject({ code: "leaseLost" });

      const delivering = await first.ledger.claim(121, 1000);
      expect(delivering?.task.id).toBe(pair[0].id);
      const deliveryScope = await first.ledger.bind(
        delivering!.lease,
        { sessionId: "out-session", runId: "out-run" },
        122,
      );
      const digest = "d".repeat(64);
      await first.ledger.draft(deliveryScope, digest, 123);
      await first.reviews.configure(concurrent.owner, concurrent.project, true, 0, 124);
      const outputReview = (await second.reviews.claim(125))!;
      expect(outputReview.task.id).toBe(pair[0].id);
      const audited = await second.reviews.bind(
        outputReview.review,
        { sessionId: "audit-session", runId: "audit-run" },
        126,
      );
      await second.reviews.finish(audited, digest, true, 127);
      expect(await first.reviews.pending()).toMatchObject({ id: audited.id });
      expect(await first.reviews.latestFor(concurrent.owner, [pair[0].id, pair[0].id])).toHaveLength(1);
      expect(await first.reviews.latestFor("other-owner", [pair[0].id])).toEqual([]);
      await expect(first.reviews.admit(audited, "wrong-report", digest, 128)).rejects.toMatchObject({
        code: "conflict",
      });
      await first.reviews.admit(audited, digest, digest, 129);
      expect(await second.reviews.pending()).toBeNull();
      await first.ledger.outputFailed(concurrent.owner, pair[0].id, "wrong-output", 130);
      expect((await second.ledger.nextOutput(130))?.outputAttempts).toBe(0);
      await first.ledger.outputFailed(concurrent.owner, pair[0].id, digest, 130);
      expect(await second.ledger.nextOutput(1129)).toBeNull();
      expect((await second.ledger.nextOutput(1130))?.outputAttempts).toBe(1);
      await second.ledger.outputFailed(concurrent.owner, pair[0].id, digest, 1130);
      expect(await first.ledger.nextOutput(3129)).toBeNull();
      expect((await first.ledger.nextOutput(3130))?.outputAttempts).toBe(2);
      expect(await second.ledger.retryOutput(concurrent.owner, pair[0].id, 1131)).toMatchObject({
        outputAttempts: 0,
        nextOutputAt: 0,
      });
      const final = await first.ledger.complete(concurrent.owner, pair[0].id, digest, receipt, 1132);
      expect(await second.ledger.complete(concurrent.owner, pair[0].id, digest, receipt, 1133)).toEqual(final);
      await expect(
        second.ledger.complete(concurrent.owner, pair[0].id, digest, laterReceipt, 1134),
      ).rejects.toMatchObject({
        code: "conflict",
      });

      const generation = first.generation,
        owner = "owner-generation",
        snapshot = {
          commit: "1".repeat(40),
          documents: [
            { id: "document-one", parentId: null, version: "saved-one" },
            { id: "document-two", parentId: null, version: "saved-two" },
          ],
        };
      await generation.configureBudgets({
        installationDaily: 1,
        ownerDaily: 1,
        installationPending: 1,
        ownerPending: 1,
      });
      await generation.policies.configure(
        owner,
        "personal",
        {
          ...defaultGenerationPolicy(),
          enabled: true,
          purpose: "Summarize saved sources",
          selection: { all: true, documents: [], subtrees: [], excludeDocuments: [], excludeSubtrees: [] },
          backfill: true,
        },
        snapshot,
        1000,
      );
      const generated = submission(owner),
        lease = (await generation.queue.claim(2501))!;
      const wrongSource = submission(owner);
      await expect(
        first.ledger.create(wrongSource, 2502, (id, created, now) =>
          generation.admission.admit({ ...lease, source: { ...lease.source, kind: "web" } }, id, created, now),
        ),
      ).rejects.toMatchObject({ code: "leaseLost" });
      expect(await first.ledger.submission(owner, wrongSource.operationId, wrongSource.requestHash)).toBeNull();
      const generatedTask = await first.ledger.create(generated, 2502, (id, created, now) =>
        generation.admission.admit(lease, id, created, now),
      );
      expect((await generation.status.status(owner, "personal", 2503)).pendingTasks).toBe(1);
      expect(await generation.admission.usage(owner, "personal", 2503)).toBe(1);
      expect((await second.ledger.create(generated, 2504)).id).toBe(generatedTask.id);
      expect(await generation.admission.usage(owner, "personal", 2505)).toBe(1);
      const manual = { ...generated, operationId: randomUUID() };
      expect((await second.ledger.create(manual, 2506)).id).toBe(generatedTask.id);
      expect((await first.ledger.create(manual, 2507)).id).toBe(generatedTask.id);
      const [origin] = await fixture.sql.unsafe(
        "SELECT `manual` AS adopted FROM panda_force_knowledge_generation_origins WHERE owner=? AND taskId=?",
        [owner, generatedTask.id],
      );
      expect(Number(origin.adopted)).toBe(1);
      const blocked = submission(owner),
        nextLease = (await generation.queue.claim(4503))!;
      await expect(
        first.ledger.create(blocked, 4504, (id, created, now) =>
          generation.admission.admit(nextLease, id, created, now),
        ),
      ).rejects.toMatchObject({ code: "budget" });
      expect(await first.ledger.submission(owner, blocked.operationId, blocked.requestHash)).toBeNull();
      await generation.policies.configure(
        owner,
        "personal",
        { ...defaultGenerationPolicy(), revision: 1, backfill: false },
        null,
        4505,
      );
      expect((await first.ledger.get(owner, generatedTask.id)).state).toBe("queued");
      await first.access.revoke({ owner, project: "personal" }, 4506);
      expect((await generation.status.status(owner, "personal", 4507)).pendingTasks).toBe(0);
      expect((await first.ledger.get(owner, generatedTask.id)).state).toBe("cancelled");
      expect(await generation.auditBudgets()).toEqual({ repaired: false });
      const nativeRoot = join(root, "native-feature"),
        unavailable = async (): Promise<never> => {
          throw Error("Unexpected content or engine access");
        },
        feature = createKnowledgeFeature({
          stateRoot: nativeRoot,
          storage: first,
          content: { authorize: async () => {}, capture: unavailable, current: async () => false, save: unavailable },
          profile: unavailable,
          engine: () => {
            throw Error("Unexpected engine access");
          },
          available: () => false,
          owner: () => owner,
          report: () => {},
        });
      try {
        expect((await feature.service.list(input.owner, "personal")).some((row) => row.id === saved.id)).toBe(true);
        expect(await Bun.file(join(nativeRoot, "data", "knowledge.sqlite")).exists()).toBe(false);
      } finally {
        await feature.close();
      }
      expect(await registry.inspect(schema)).toEqual([]);
    } finally {
      await fixture.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  180000,
);
guarded(
  "search snapshots preserve configured identities and keep resource read, deletion and uncertain-reference fences native",
  async () => {
    const fixture = await isolatedMySQLDatabase("search"),
      root = await mkdtemp(join(tmpdir(), "search-mysql-"));
    try {
      const path = join(root, "search.sqlite"),
        source = openSearchDatabase(path);
      const instance = (source.query("SELECT value FROM search_meta WHERE id='instance'").get() as { value: string })
        .value;
      source.close();
      const registry = new DatabaseRegistry().register(mysqlDataMigrationModule).register(mysqlSearchModule),
        schema = new MySQLSchemaConnection(fixture.sql);
      await registry.upgrade(schema);
      await migrateSearchSnapshot({ sql: fixture.sql, snapshotPath: path, migrationId: "search-v1" });
      const db = new MySQLMetadataContext(fixture.sql, "search"),
        sources = new MySQLSearchSourceRegistry(db);
      expect((await sources.binding()).source).toBe("builtin");
      expect(
        (await db.one<{ value: string }>("SELECT value FROM panda_force_search_meta WHERE id='instance'"))!.value,
      ).toBe(instance);
      let now = 1000;
      const jobs = new MySQLSearchJobs(db, () => now),
        resources = new MySQLSearchIndexResources(db, () => now);
      const scope = { owner: "owner-a", project: "personal", source: "builtin" };
      const configured = await jobs.configure(scope, { ...DEFAULT_SEARCH_SETTINGS, enabled: true }, 0);
      expect(configured.owner).toBe(scope.owner);
      expect(await jobs.get({ ...scope, owner: "other-owner" })).toBeNull();
      const shared = { ...scope, project: "shared-project" };
      await jobs.configure(shared, { ...DEFAULT_SEARCH_SETTINGS, enabled: false }, 0);
      expect((await jobs.get({ ...shared, owner: "other-owner" }))!.owner).toBe(scope.owner);
      await expect(
        jobs.configure({ ...shared, owner: "other-owner" }, { ...DEFAULT_SEARCH_SETTINGS, enabled: false }, 0),
      ).rejects.toMatchObject({ code: "conflict" });
      const expired = (await jobs.claim())!;
      expect(expired.key).toBe(configured.key);
      expect(await jobs.progress(expired, { phase: "text", completed: 12, total: 80 })).toBe(true);
      expect(await jobs.progress(expired, { phase: "text", completed: 3, total: 80 })).toBe(false);
      expect(await jobs.progress(expired, { phase: "text", completed: 81, total: 80 })).toBe(false);
      expect((await jobs.view(await jobs.get(scope))).progress).toMatchObject({
        phase: "text",
        completed: 12,
        total: 80,
        startedAt: now,
      });
      expect(await jobs.claim()).toBeNull();
      now += 120001;
      const replacement = (await jobs.claim())!;
      expect(replacement).not.toBeNull();
      expect(await jobs.heartbeat(expired)).toBe(false);
      expect(await jobs.heartbeat(replacement)).toBe(true);
      expect(await jobs.progress(expired, { phase: "vector", completed: 5, total: 8 })).toBe(false);
      expect(await jobs.progress(replacement, { phase: "vector", completed: 5, total: 8 })).toBe(true);
      expect(await jobs.progress(replacement, { phase: "knowledge", completed: 8, total: 8 })).toBe(false);
      const active = {
        text: { name: "a".repeat(64), provider: "local" },
        vector: null,
        analyzer: DEFAULT_SEARCH_SETTINGS.analyzer,
        source: await sources.get("builtin"),
        sourceRevision: 1,
        settingsRevision: configured.revision,
        embedding: null,
        textFingerprint: "fixture",
      };
      expect(await jobs.complete(expired, active, "saved", 1)).toBe(false);
      expect(await jobs.complete(replacement, active, "saved", 1)).toBe(true);
      const audits = new MySQLSearchAudits(db, () => now),
        ready = (await jobs.get(scope))!,
        auditTicket = (await audits.claim(ready, 1))!;
      expect(auditTicket).not.toBeNull();
      expect(await audits.claim(ready, 1)).toBeNull();
      expect(
        await audits.finish(
          auditTicket,
          { status: "healthy", action: "none", checks: ["fixture-metadata"], count: 1 },
          () => {
            throw Error("Healthy audit cannot rebuild");
          },
        ),
      ).toBe(true);
      expect((await audits.view(ready, 1)).latest!.status).toBe("healthy");
      await audits.request(ready, 1);
      const interrupted = (await audits.claim(ready, 1))!;
      await expect(
        audits.finish(interrupted, { status: "missing", action: "rebuild", checks: [], count: 0 }, async () => {
          expect(await jobs.invalidate(ready.key, ready)).toBe(true);
          throw new Error("Repair admission failed");
        }),
      ).rejects.toThrow("Repair admission failed");
      expect(await jobs.get(scope)).toEqual(ready);
      expect(await audits.view(ready, 1)).toMatchObject({ running: true, latest: { status: "healthy" } });
      expect(
        await audits.finish(interrupted, { status: "unavailable", action: "none", checks: [], count: 0 }, () => {
          throw new Error("An unavailable audit cannot request a rebuild");
        }),
      ).toBe(true);
      expect((await audits.view(ready, 1)).nextAt).toBe(now + 30000);
      expect(await audits.claim(ready, 1)).toBeNull();
      await audits.request(ready, 1);
      const staleAudit = (await audits.claim(ready, 1))!;
      await jobs.configure(scope, { ...DEFAULT_SEARCH_SETTINGS, enabled: true }, 1);
      let repairs = 0;
      await audits.finish(staleAudit, { status: "missing", action: "rebuild", checks: [], count: 0 }, () => {
        repairs++;
        return jobs.invalidate(ready.key, ready);
      });
      expect(repairs).toBe(0);
      expect((await audits.view(await jobs.get(scope), 1)).latest!.status).toBe("superseded");
      const storage = "1".repeat(64),
        name = "2".repeat(64),
        allocation = await resources.reserve(storage, name, "recipe", "marker");
      const physical = { name, identity: "9223372036854775807", marker: "marker" },
        reference = {
          name,
          provider: "milvus",
          integrity: {
            schema: 1 as const,
            format: "milvus-seal/1",
            recipe: "recipe",
            digest: "3".repeat(64),
            count: 0,
          },
        };
      expect(await resources.seal({ ...allocation, token: allocation.token! }, physical, reference)).toBe(true);
      expect((await resources.get(storage, name))!.identity).toBe(physical.identity);
      expect(await mysqlResourceActivationAllowed(db, reference)).toBe(true);
      expect(
        await mysqlResourceActivationAllowed(db, { ...reference, integrity: { ...reference.integrity, count: 1 } }),
      ).toBe(false);
      const read = await resources.pin(storage, name);
      await resources.release({ ...allocation, token: allocation.token! });
      expect(await resources.claimDrop(storage, name, null, true)).toBeNull();
      await resources.unpin(read);
      const drop = await resources.claimDrop(storage, name, null, true);
      expect(drop).not.toBeNull();
      await db.execute(
        "INSERT INTO panda_force_search_meta(id,value) VALUES('index-reference-orphan-floor','damaged')",
      );
      expect(await mysqlReadReferenceBarrier(db)).toEqual({ floor: Infinity, uncertain: true });
      expect(await resources.mayDrop(drop!, null)).toBe(false);
      await db.execute("DELETE FROM panda_force_search_meta WHERE id='index-reference-orphan-floor'");
      await db.execute("INSERT INTO panda_force_search_meta(id,value) VALUES('unverified-index-references','1')");
      expect(await resources.mayDrop(drop!, null)).toBe(false);
      const scans = new MySQLSearchResourceScans(db, () => now),
        operation = randomUUID();
      await scans.request(storage, operation, "configured-profile");
      await scans.request(storage, operation, "configured-profile");
      expect(await scans.connection(storage)).toBe("configured-profile");
      const ticket = await scans.claim(storage, false);
      expect(ticket).not.toBeNull();
      expect(
        await scans.finish(ticket!, { physical: null, allocations: null }, [
          { name, status: "protected", missing: false },
        ]),
      ).toBe(true);
      const completedScan = await scans.view(storage, false);
      expect(completedScan.summary.protected).toBe(1);

      const damagedOperation = randomUUID();
      await scans.request(storage, damagedOperation, "configured-profile");
      const stale = (await scans.claim(storage, false))!;
      const occupied = stale.epoch + 1;
      await db.execute("INSERT INTO panda_force_search_resource_requests VALUES(?,?,?,?)", [
        storage,
        randomUUID(),
        occupied,
        now,
      ]);
      await db.execute("UPDATE panda_force_search_resource_scans SET `cursor`='invalid' WHERE storage=?", [storage]);
      const receipts = () =>
        db.all("SELECT * FROM panda_force_search_resource_requests WHERE storage=? ORDER BY operation", [storage]);
      const preserved = await receipts();
      const checkpoint = () =>
        db.one("SELECT epoch,state,token,`cursor` FROM panda_force_search_resource_scans WHERE storage=?", [storage]);
      const damaged = await checkpoint();
      await fixture.sql.unsafe(`CREATE TRIGGER fail_scan_recovery BEFORE INSERT ON panda_force_search_meta
        FOR EACH ROW BEGIN IF NEW.id LIKE 'resource-scan-recovery:%' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='recovery-marker-unavailable'; END IF; END`);
      await expect(scans.view(storage, false)).rejects.toThrow("recovery-marker-unavailable");
      expect(await checkpoint()).toEqual(damaged);
      await fixture.sql.unsafe("DROP TRIGGER fail_scan_recovery");

      await fixture.sql.unsafe(`CREATE TRIGGER reject_repeated_scan_recovery BEFORE UPDATE ON panda_force_search_meta
        FOR EACH ROW BEGIN IF OLD.id LIKE 'resource-scan-recovery:%' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='recovery-marker-repeated'; END IF; END`);
      const peerPool = new SQL({
        ...(await Bun.file(process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE!).json()),
        database: (await fixture.sql`SELECT DATABASE() selected`)[0].selected,
        adapter: "mysql",
        max: 1,
      });
      try {
        const peer = new MySQLSearchResourceScans(new MySQLMetadataContext(peerPool, "search"), () => now);
        const views = await Promise.all([scans.view(storage, false), peer.view(storage, false)]);
        expect(views[1]).toEqual(views[0]);
        expect(views[0]).toMatchObject({
          state: "queued",
          previous: { completedAt: completedScan.completedAt, summary: completedScan.summary },
        });
        expect(await peer.connection(storage)).toBe("configured-profile");
      } finally {
        await peerPool.close({ timeout: 1 });
        await fixture.sql.unsafe("DROP TRIGGER reject_repeated_scan_recovery");
      }
      expect(await scans.heartbeat(stale)).toBeFalse();
      expect(await scans.finish(stale, { physical: null, allocations: null }, [])).toBeFalse();
      const repaired = (await scans.claim(storage, false))!;
      expect(repaired.epoch).not.toBe(stale.epoch);
      expect(repaired.epoch).not.toBe(occupied);
      expect(repaired.cursor).toEqual({ physical: "", allocations: "" });
      await scans.request(storage, damagedOperation, "other-profile");
      expect(await scans.connection(storage)).toBe("configured-profile");
      expect(await receipts()).toEqual(preserved);
      expect(await resources.mayDrop(drop!, null)).toBe(false);

      expect(
        await scans.finish(repaired, { physical: name, allocations: name }, [
          { name, status: "protected", missing: false },
        ]),
      ).toBeTrue();
      const batch = (await scans.claim(storage, false))!;
      await db.execute("UPDATE panda_force_search_resource_observations SET missing=2 WHERE storage=? AND epoch=?", [
        storage,
        batch.epoch,
      ]);
      const observations = () =>
        db.all("SELECT * FROM panda_force_search_resource_observations WHERE storage=? AND epoch=?", [
          storage,
          batch.epoch,
        ]);
      const beforeBatch = await observations();
      expect(
        await scans.finish(batch, { physical: null, allocations: null }, [
          { name: "d".repeat(64), status: "unowned", missing: false },
          { name, status: "removed", missing: false },
        ]),
      ).toBeFalse();
      expect(await observations()).toEqual(beforeBatch);
      expect(await scans.heartbeat(batch)).toBeFalse();
      expect((await scans.view(storage, false)).state).toBe("queued");
      expect(await scans.connection(storage)).toBe("configured-profile");
      expect(await receipts()).toEqual(preserved);

      const retryBatch = (await scans.claim(storage, false))!;
      const end = { physical: null, allocations: null };
      const protectedResources = [{ name, status: "protected" as const, missing: false }];
      await fixture.sql.unsafe(`CREATE TRIGGER fail_scan_checkpoint BEFORE UPDATE ON panda_force_search_resource_scans
        FOR EACH ROW BEGIN IF NEW.batches>OLD.batches THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='scan-checkpoint-unavailable'; END IF; END`);
      await expect(scans.finish(retryBatch, end, protectedResources)).rejects.toThrow("scan-checkpoint-unavailable");
      expect(await scans.heartbeat(retryBatch)).toBeTrue();
      expect(
        await db.all("SELECT * FROM panda_force_search_resource_observations WHERE storage=? AND epoch=?", [
          storage,
          retryBatch.epoch,
        ]),
      ).toEqual([]);
      await fixture.sql.unsafe("DROP TRIGGER fail_scan_checkpoint");
      expect(await scans.finish(retryBatch, end, protectedResources)).toBeTrue();
      expect(await scans.finish(retryBatch, end, protectedResources)).toBeFalse();
      expect((await scans.view(storage, false)).summary.protected).toBe(1);

      const nativeRoot = join(root, "native-feature"),
        storageBackend = await createMySQLSearchPersistence(fixture.sql, {
          stateRoot: nativeRoot,
          connections: [],
          knowledge: [],
        }),
        feature = await createSearchFeature({
          stateRoot: nativeRoot,
          storage: storageBackend,
          appRoot: process.cwd(),
          env: {},
          content: {
            authorize: async () => {},
            head: async () => "empty",
            snapshot: async () => ({ commit: "empty", documents: [] }),
            current: async () => [],
          },
          owner: () => scope.owner,
          administrator: () => true,
          report: () => {},
        });
      try {
        expect((await feature.api.catalog({} as never)).binding.source).toBe("builtin");
        expect(await Bun.file(join(nativeRoot, "data", "search.sqlite")).exists()).toBe(false);
      } finally {
        await feature.close();
      }
      expect(await registry.inspect(schema)).toEqual([]);
    } finally {
      await fixture.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  180000,
);

for (const backend of ["SQLite", "MySQL"] as const) {
  test.skipIf(backend === "MySQL" && !process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
    `generation policies fence stale checks and cap consecutive scan backoff on ${backend}`,
    async () => {
      const fixture = backend === "MySQL" ? await isolatedMySQLDatabase("knowledge", { max: 1 }) : undefined;
      const sqlite = fixture ? undefined : openKnowledgeDatabase(":memory:");
      try {
        if (fixture)
          await new DatabaseRegistry().register(mysqlKnowledgeModule).upgrade(new MySQLSchemaConnection(fixture.sql));
        const policies = fixture
          ? (await createMySQLKnowledgePersistence(fixture.sql)).generation.policies
          : new KnowledgeGenerationPolicies(sqlite!, knowledgeTaskLedger(sqlite!));
        const owner = "owner-policy";
        const project = "personal";
        const change = {
          ...defaultGenerationPolicy(),
          purpose: "Summarize saved sources",
          selection: { all: true, documents: [], subtrees: [], excludeDocuments: [], excludeSubtrees: [] },
          enabled: true,
          backfill: false,
        };
        const documents = [{ id: "original-document", parentId: null, version: "original-version" }];
        const before = { commit: "a".repeat(40), documents };
        const after = { commit: "b".repeat(40), documents };
        const first = (await policies.configure(owner, project, change, before, 1000)).policy;
        expect(first.revision).toBe(1);

        let now = 1000;
        for (const delay of [5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]) {
          await policies.checked(first, now, true);
          expect(await policies.next(now + delay - 1)).toBeNull();
          now += delay;
          expect(await policies.next(now)).toEqual(first);
        }

        const replacement = await Promise.allSettled(
          [after, before].map((snapshot) =>
            Promise.resolve().then(() =>
              policies.configure(owner, project, { ...change, revision: first.revision }, snapshot, now),
            ),
          ),
        );
        expect(replacement.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
        expect(replacement.find(({ status }) => status === "rejected")).toMatchObject({
          reason: { code: "conflict" },
        });
        const current = await policies.policy(owner, project);
        expect(current.revision).toBe(2);

        await policies.checked(first, now, true);
        await policies.checked(
          { ...current, observedCommit: current.observedCommit === before.commit ? after.commit : before.commit },
          now,
          true,
        );
        expect(await policies.next(now)).toEqual(current);
        await policies.checked(current, now, true);
        expect(await policies.next(now + 4999)).toBeNull();
        expect(await policies.next(now + 5000)).toEqual(current);
        await policies.checked(current, now + 5000, false);
        await policies.checked(current, now + 10000, true);
        expect(await policies.next(now + 15000)).toEqual(current);

        if (fixture) {
          await fixture.sql
            .unsafe(`CREATE TRIGGER refuse_test_job BEFORE INSERT ON panda_force_knowledge_generation_jobs
            FOR EACH ROW BEGIN IF NEW.documentId = 'refused-write' THEN
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'generation-test-job-write';
            END IF; END`);
        } else {
          sqlite!.exec(`CREATE TEMP TRIGGER refuse_test_job BEFORE INSERT ON knowledge_generation_jobs
            WHEN NEW.documentId = 'refused-write' BEGIN SELECT RAISE(FAIL, 'generation-test-job-write'); END`);
        }
        const failedSnapshot = {
          commit: "c".repeat(40),
          documents: [
            { id: "first-write", parentId: null, version: "next-version" },
            { id: "refused-write", parentId: null, version: "next-version" },
          ],
        };
        await expect(
          Promise.resolve().then(() =>
            policies.configure(owner, project, { ...change, revision: current.revision }, failedSnapshot, now),
          ),
        ).rejects.toThrow("generation-test-job-write");
        expect(await policies.policy(owner, project)).toEqual(current);
        const jobs = fixture
          ? await fixture.sql`SELECT documentId,policyRevision FROM panda_force_knowledge_generation_jobs`
          : sqlite!.query("SELECT documentId,policyRevision FROM knowledge_generation_jobs").all();
        expect(jobs).toEqual([{ documentId: "original-document", policyRevision: current.revision }]);
      } finally {
        sqlite?.close();
        await fixture?.close();
      }
    },
  );
}

for (const backend of ["SQLite", "MySQL"] as const) {
  test.skipIf(backend === "MySQL" && !process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
    `generation queue atomically replaces revisions and fences stale leases on ${backend}`,
    async () => {
      const fixture = backend === "MySQL" ? await isolatedMySQLDatabase("genqueue", { max: 1 }) : undefined;
      const sqlite = fixture ? undefined : openKnowledgeDatabase(":memory:");
      try {
        if (fixture)
          await new DatabaseRegistry().register(mysqlKnowledgeModule).upgrade(new MySQLSchemaConnection(fixture.sql));
        const generation = fixture
          ? (await createMySQLKnowledgePersistence(fixture.sql)).generation
          : {
              policies: new KnowledgeGenerationPolicies(sqlite!, knowledgeTaskLedger(sqlite!)),
              queue: new KnowledgeGenerationQueue(sqlite!, knowledgeTaskLedger(sqlite!)),
            };
        const { policies, queue } = generation;
        const owner = "owner-queue",
          project = "personal";
        const document = { id: "a-existing", parentId: null, version: "version-one" };
        const before = { commit: "a".repeat(40), documents: [document, { ...document, id: "z-removed" }] };
        const after = { commit: "b".repeat(40), documents: [{ ...document, version: "version-two" }] };
        const options = {
          ...defaultGenerationPolicy(),
          purpose: "Summarize saved sources",
          enabled: true,
          backfill: true,
          selection: { all: true, documents: [], subtrees: [], excludeDocuments: [], excludeSubtrees: [] },
        };
        const { policy } = await policies.configure(owner, project, options, before, 1000);
        const expired = (await queue.claim(2501))!;
        expect(expired.source.id).toBe(document.id);
        const original = (await queue.claim(32_502))!;
        expect(original.source.id).toBe(document.id);
        expect(original.token).not.toBe(expired.token);
        if (fixture) {
          await fixture.sql
            .unsafe(`CREATE TRIGGER refuse_queue_write BEFORE INSERT ON panda_force_knowledge_generation_jobs
            FOR EACH ROW BEGIN IF NEW.documentId = 'refused-write' THEN
              SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'generation-queue-write';
            END IF; END`);
        } else {
          sqlite!.exec(`CREATE TEMP TRIGGER refuse_queue_write BEFORE INSERT ON knowledge_generation_jobs
            WHEN NEW.documentId = 'refused-write' BEGIN SELECT RAISE(FAIL, 'generation-queue-write'); END`);
        }
        const refused = { ...after, documents: [...after.documents, { ...document, id: "refused-write" }] };
        await expect(Promise.resolve().then(() => queue.reconcile(policy, refused, 32_503))).rejects.toThrow(
          "generation-queue-write",
        );
        expect(await policies.policy(owner, project)).toEqual(policy);
        await queue.heartbeat(original, 32_504);
        const ids = () =>
          fixture
            ? fixture.sql`SELECT documentId,version FROM panda_force_knowledge_generation_jobs ORDER BY documentId`
            : sqlite!.query("SELECT documentId,version FROM knowledge_generation_jobs ORDER BY documentId").all();
        expect(await ids()).toEqual(
          [document, { ...document, id: "z-removed" }].map(({ id, version }) => ({ documentId: id, version })),
        );

        expect(await queue.reconcile(policy, after, 32_600)).toEqual([]);
        expect((await policies.policy(owner, project)).observedCommit).toBe(after.commit);
        expect(await ids()).toEqual([{ documentId: document.id, version: "version-two" }]);
        await expect(Promise.resolve().then(() => queue.heartbeat(original, 32_800))).rejects.toMatchObject({
          code: "leaseLost",
        });
        await queue.release(original, 32_800, 99_000, true, true);
        expect(await queue.claim(34_099)).toBeNull();
        let next = (await queue.claim(34_100))!;
        expect(next.source.version).toBe("version-two");
        expect(next.operationId).not.toBe(original.operationId);
        for (const retry of [34_200, 34_300]) {
          await queue.release(next, retry - 10, retry, true, true);
          expect(await queue.claim(retry - 1)).toBeNull();
          next = (await queue.claim(retry))!;
        }
        await queue.release(next, 34_310, 34_400, true, true);
        expect(await queue.claim(90_000)).toBeNull();
      } finally {
        sqlite?.close();
        await fixture?.close();
      }
    },
  );
}

for (const backend of ["SQLite", "MySQL"] as const) {
  test.skipIf(backend === "MySQL" && !process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
    `scan scheduling preserves lease boundaries and rolls back an unrecorded request on ${backend}`,
    async () => {
      const fixture = backend === "MySQL" ? await isolatedMySQLDatabase("search", { max: 1 }) : undefined;
      const sqlite = fixture ? undefined : openSearchDatabase(":memory:");
      let now = 100;
      try {
        if (fixture)
          await new DatabaseRegistry().register(mysqlSearchModule).upgrade(new MySQLSchemaConnection(fixture.sql));
        const scans = fixture
          ? new MySQLSearchResourceScans(new MySQLMetadataContext(fixture.sql, "search"), () => now)
          : new SearchResourceScans(sqlite!, () => now);
        const storage = "a".repeat(64);
        const firstOperation = randomUUID();
        expect(await scans.claim(storage, false)).toBeNull();
        await scans.request(storage, firstOperation, "first-profile");
        await scans.request(storage, firstOperation, "ignored-profile");
        expect(await scans.connection(storage)).toBe("first-profile");

        const ticket = (await scans.claim(storage, false))!;
        expect(await scans.heartbeat(ticket)).toBeTrue();
        expect(await scans.heartbeat(ticket)).toBeTrue();
        now += 120000;
        expect(await scans.heartbeat(ticket)).toBeFalse();
        const expired = await scans.view(storage, false);
        expect(expired.state).toBe("queued");
        await scans.fail(ticket, "forbidden");
        expect(await scans.view(storage, false)).toEqual(expired);
        const replacement = (await scans.claim(storage, false))!;
        expect(replacement.epoch).toBe(ticket.epoch);
        expect(replacement.token).not.toBe(ticket.token);
        expect(
          await scans.finish(replacement, { physical: null, allocations: null }, [
            { name: "b".repeat(64), status: "protected", missing: false },
          ]),
        ).toBeTrue();
        const complete = await scans.view(storage, false);
        expect(complete).toMatchObject({ state: "ready", completedAt: now, nextAt: null, summary: { protected: 1 } });

        const nextOperation = randomUUID();
        if (fixture) {
          await fixture.sql
            .unsafe(`CREATE TRIGGER reject_scan_receipt BEFORE INSERT ON panda_force_search_resource_requests
            FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='scan-test-receipt-write'`);
        } else {
          sqlite!.exec(`CREATE TEMP TRIGGER reject_scan_receipt BEFORE INSERT ON search_resource_requests
            BEGIN SELECT RAISE(FAIL, 'scan-test-receipt-write'); END`);
        }
        await expect(
          Promise.resolve().then(() => scans.request(storage, nextOperation, "second-profile")),
        ).rejects.toThrow("scan-test-receipt-write");
        expect(await scans.view(storage, false)).toEqual(complete);
        expect(await scans.connection(storage)).toBe("first-profile");
        const receipts = async () =>
          fixture
            ? await fixture.sql`SELECT operation FROM panda_force_search_resource_requests WHERE storage=${storage} ORDER BY operation`
            : sqlite!
                .query("SELECT operation FROM search_resource_requests WHERE storage=? ORDER BY operation")
                .all(storage);
        expect(await receipts()).toEqual([{ operation: firstOperation }]);

        if (fixture) await fixture.sql.unsafe("DROP TRIGGER reject_scan_receipt");
        else sqlite!.exec("DROP TRIGGER reject_scan_receipt");
        await scans.request(storage, nextOperation, "second-profile");
        await scans.request(storage, nextOperation, "ignored-profile");
        expect(await scans.connection(storage)).toBe("second-profile");
        expect(await scans.view(storage, false)).toMatchObject({
          state: "queued",
          previous: { completedAt: complete.completedAt, summary: complete.summary },
        });
        expect(await receipts()).toEqual([firstOperation, nextOperation].sort().map((operation) => ({ operation })));
      } finally {
        sqlite?.close();
        await fixture?.close();
      }
    },
  );
}
