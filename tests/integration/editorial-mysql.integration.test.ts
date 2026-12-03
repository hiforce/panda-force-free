import { test, expect } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedMySQLDatabase, settlesBefore, whileHolding, type HoldWork } from "../support/mysql-database.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlEditorialModule } from "../../src/server/database/modules/editorial.js";
import { mysqlDataMigrationModule } from "../../src/server/database/modules/migrations.js";
import { EditorialRepository } from "../../src/server/editorial/repository.js";
import { EditorialJobRepository } from "../../src/server/editorial/jobs/repository.js";
import { MySQLEditorialRepository } from "../../src/server/editorial/mysql-repository.js";
import { MySQLEditorialSession } from "../../src/server/editorial/mysql-session.js";
import { MySQLEditorialJobRepository } from "../../src/server/editorial/jobs/mysql-repository.js";
import { MySQLEditorialWorker } from "../../src/server/editorial/jobs/mysql-worker.js";
import { importEditorialSQLite } from "../../src/server/editorial/mysql-import.js";
import { createMySQLEditorialFeature } from "../../src/server/editorial/integration/mysql-feature.js";
import { editorialPayloadDigest } from "../../src/server/editorial/proposal-records.js";
import type { AsyncEditorialSources, AppliedEditorialSource } from "../../src/server/editorial/async-ports.js";
import type { EditorialApplicationIntent, EditorialProposal } from "../../src/shared/editorial/contracts.js";

function editorialStores(pool: ConstructorParameters<typeof MySQLEditorialSession>[0]) {
  const session = new MySQLEditorialSession(pool);
  return { session, proposals: new MySQLEditorialRepository(session), jobs: new MySQLEditorialJobRepository(session) };
}

const enabled = !!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE,
  ref = {
    projectId: "project-1",
    documentId: "document-1",
    revisionId: "revision-1",
    version: 1,
    sourceHash: "a".repeat(64),
  };
const proposal = (id = randomUUID()): EditorialProposal => ({
  schema: 1,
  id,
  source: ref,
  mode: "spacing",
  producer: { kind: "rules", version: "1" },
  edits: [],
  truncated: false,
  createdAt: 10000,
});
const jobSpec = (id = randomUUID()) => ({
  schema: 1 as const,
  id,
  proposalId: randomUUID(),
  source: { ref },
  mode: "proofread" as const,
  profile: { id: "review", kind: "responses" as const, engine: "responses", model: "fixture", version: "1" },
});
test.skipIf(!enabled)(
  "editorial MySQL import preserves proposal/history order and leases; native job transactions fence cancellation and roll back proposals",
  async () => {
    const f = await isolatedMySQLDatabase("editorial"),
      root = await mkdtemp(join(tmpdir(), "editorial-mysql-")),
      db = new Database(join(root, "source.sqlite"));
    try {
      const legacy = new EditorialRepository(db),
        jobs = new EditorialJobRepository(db),
        a = proposal(),
        b = proposal(),
        spec = jobSpec();
      legacy.create("owner", "request-a", a);
      legacy.create("owner", "request-b", b);
      jobs.create("owner", "request-job", spec, 10000);
      const snapshotPath = join(root, "snapshot.sqlite");
      db.query("VACUUM INTO ?").run(snapshotPath);
      const schema = new MySQLSchemaConnection(f.sql);
      await new DatabaseRegistry().register(mysqlDataMigrationModule).register(mysqlEditorialModule).upgrade(schema);
      await importEditorialSQLite({ sql: f.sql, snapshotPath, migrationId: "editorial-v1" });
      await importEditorialSQLite({ sql: f.sql, snapshotPath, migrationId: "editorial-v1" });
      expect(await mysqlEditorialModule.inspect(schema)).toEqual([]);
      const session = new MySQLEditorialSession(f.sql),
        repo = new MySQLEditorialRepository(session),
        first = new MySQLEditorialJobRepository(session),
        second = new MySQLEditorialJobRepository(new MySQLEditorialSession(f.sql));
      expect(await repo.get("owner", a.id)).toEqual(legacy.get("owner", a.id));
      expect(await repo.list("owner", ref.documentId, ref.projectId)).toEqual([b.id, a.id]);
      expect(await repo.historyPage("owner", ref.documentId, null, ref.projectId)).toEqual(
        legacy.historyPage("owner", ref.documentId, null, ref.projectId),
      );
      const anotherProject = { ...proposal(), source: { ...ref, projectId: "project-2" } };
      for (const value of [...Array.from({ length: 49 }, () => proposal()), anotherProject]) {
        legacy.create("owner", "history-" + value.id, value);
        await repo.create("owner", "history-" + value.id, value);
      }
      const history = await repo.historyPage("owner", ref.documentId, null, ref.projectId);
      expect(history.reviews).toHaveLength(50);
      expect(history).toEqual(legacy.historyPage("owner", ref.documentId, null, ref.projectId));
      expect(history.nextCursor).not.toBeNull();
      const older = await repo.historyPage("owner", ref.documentId, history.nextCursor, ref.projectId);
      expect(older.reviews.map(({ id }) => id)).toEqual([a.id]);
      expect(older.nextCursor).toBeNull();
      expect((await repo.historyPage("owner", ref.documentId, null, "project-2")).reviews.map(({ id }) => id)).toEqual([
        anotherProject.id,
      ]);
      expect((await repo.historyPage("owner", ref.documentId, null)).reviews).toEqual([]);
      const [{ payload, digest }] =
        await f.sql`SELECT payload,digest FROM panda_force_editorial_history WHERE id=${b.id}`;
      const malformed = '{"invalid":';
      await f.sql`UPDATE panda_force_editorial_history SET payload=${malformed},digest=${editorialPayloadDigest(malformed)} WHERE id=${b.id}`;
      await expect(repo.historyPage("owner", ref.documentId, null, ref.projectId)).rejects.toMatchObject({
        status: 503,
      });
      await f.sql`UPDATE panda_force_editorial_history SET payload=${payload},digest=${digest} WHERE id=${b.id}`;
      await expect(repo.get("other", a.id)).rejects.toMatchObject({ status: 404 });
      const claims = await Promise.all([first.claim(10001, 30000), second.claim(10001, 30000)]);
      expect(claims.filter(Boolean)).toHaveLength(1);
      const claim = claims.find(Boolean)!;
      await second.cancel("owner", spec.id, 10002);
      let callbacks = 0;
      await expect(
        first.complete(claim, 10003, () => {
          callbacks++;
          return a.id;
        }),
      ).rejects.toThrow("leaseLost");
      expect(callbacks).toBe(0);
      const retryId = randomUUID();
      await first.retry("owner", spec.id, retryId, 10004);
      await second.retry("owner", spec.id, retryId, 10005);
      const retried = await first.claim(10006, 30000);
      expect(retried!.job.generation).toBe(1);
      const rollback = proposal(spec.proposalId);
      await expect(
        first.complete(retried!, 10007, async () => {
          await repo.create("owner", "prepared", rollback);
          throw Error("injected rollback");
        }),
      ).rejects.toThrow("injected rollback");
      await expect(repo.get("owner", rollback.id)).rejects.toMatchObject({ status: 404 });
      expect((await first.get("owner", spec.id)).job.state).toBe("running");
      await first.complete(retried!, 10008, async () => {
        await repo.create("owner", "prepared", rollback);
        return rollback.id;
      });
      expect((await first.get("owner", spec.id)).job.state).toBe("succeeded");
      expect((await repo.get("owner", rollback.id)).proposal).toEqual(rollback);
    } finally {
      db.close();
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  90000,
);
test.skipIf(!enabled)(
  "async editorial service durably reserves selection before native writes and recovers a torn metadata receipt without rewriting a later source",
  async () => {
    const f = await isolatedMySQLDatabase("editorial");
    try {
      await new DatabaseRegistry().register(mysqlEditorialModule).upgrade(new MySQLSchemaConnection(f.sql));
      let writes = 0,
        current = { ...ref },
        applied: AppliedEditorialSource | null = null,
        allowed = true,
        revokeDuringObservation = false;
      const body = {
        schema: 1 as const,
        format: "richtext" as const,
        document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Two  spaces." }] }] },
      };
      const sources: AsyncEditorialSources = {
        authorize: async () => {
          if (!allowed) throw Error("access revoked");
          return async () => {
            await Promise.resolve();
            if (!allowed) throw Error("access revoked");
          };
        },
        current: async () => current,
        revision: async () => ({ ref, body }),
        applied: async () => {
          if (revokeDuringObservation) allowed = false;
          return applied;
        },
        apply: async (intent, _body, completion) => {
          const previous = await completion.receipt();
          if (previous) return previous;
          if (!applied) {
            writes++;
            applied = {
              ref: { ...ref, revisionId: "applied-revision", version: 2, sourceHash: "b".repeat(64) },
              commit: "c".repeat(40),
            };
            current = applied.ref;
          }
          return completion.record(applied);
        },
      };
      const stores = editorialStores(f.sql),
        feature = createMySQLEditorialFeature(stores, sources),
        prepared = await feature.service.prepare("owner", {
          id: randomUUID(),
          documentId: ref.documentId,
          revisionId: ref.revisionId,
          projectId: ref.projectId,
          mode: "spacing",
        }),
        selection = [prepared.proposal.edits[0]!.id],
        input = { id: prepared.proposal.id, digest: prepared.digest, selected: selection };
      expect(prepared.proposal.edits.length).toBe(1);
      await f.sql.unsafe(
        "CREATE TRIGGER reject_editorial_receipt BEFORE INSERT ON panda_force_editorial_applications FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected receipt failure'",
      );
      await expect(feature.service.accept("owner", input)).rejects.toThrow();
      expect(writes).toBe(1);
      expect(await stores.proposals.intent("owner", prepared.proposal.id)).not.toBeNull();
      await f.sql.unsafe("DROP TRIGGER reject_editorial_receipt");
      current = { ...ref, version: 3, revisionId: "later-revision", sourceHash: "d".repeat(64) };
      const reopened = createMySQLEditorialFeature(editorialStores(f.sql), sources).service;
      revokeDuringObservation = true;
      await expect(reopened.detail("owner", prepared.proposal.id)).rejects.toThrow("access revoked");
      expect((await stores.proposals.get("owner", prepared.proposal.id)).receipt).toBeNull();
      expect(writes).toBe(1);
      revokeDuringObservation = false;
      allowed = true;
      const recovered = await reopened.detail("owner", prepared.proposal.id);
      expect(recovered.receipt!.applied.revisionId).toBe("applied-revision");
      expect(current.revisionId).toBe("later-revision");
      expect(writes).toBe(1);
      expect(await feature.service.accept("owner", input)).toEqual(recovered.receipt);
      allowed = false;
      await expect(feature.service.detail("owner", prepared.proposal.id)).rejects.toThrow("access revoked");
    } finally {
      await f.close();
    }
  },
  90000,
);

test.skipIf(!enabled)(
  "MySQL editorial jobs recheck access at queue commit and replay submission and retry after reopening",
  async () => {
    const f = await isolatedMySQLDatabase("editorial");
    try {
      await new DatabaseRegistry().register(mysqlEditorialModule).upgrade(new MySQLSchemaConnection(f.sql));
      let revoked = true,
        current = { ...ref };
      const body = {
        schema: 1 as const,
        format: "richtext" as const,
        document: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Two spaces." }] }] },
      };
      const sources: AsyncEditorialSources = {
        authorize: async () => async () => {
          await Promise.resolve();
          if (revoked) throw Error("access revoked during queue commit");
        },
        current: async () => current,
        revision: async () => ({ ref, body }),
        applied: async () => null,
        apply: async () => {
          throw Error("unexpected source write");
        },
      };
      const profile = jobSpec().profile;
      const models = new Map([[profile.id, { profile, process: async () => '{"edits":[]}' }]]);
      const stores = editorialStores(f.sql);
      const { jobs } = createMySQLEditorialFeature(stores, sources, { models });
      const reopened = createMySQLEditorialFeature(editorialStores(f.sql), sources, { models }).jobs;
      const input = {
        id: randomUUID(),
        documentId: ref.documentId,
        revisionId: ref.revisionId,
        projectId: ref.projectId,
        profileId: profile.id,
        mode: "proofread",
      };
      await expect(jobs.submit("owner", input)).rejects.toThrow("access revoked during queue commit");
      await expect(stores.jobs.get("owner", input.id)).rejects.toMatchObject({ status: 404 });
      revoked = false;
      const [first, replay] = await Promise.all([jobs.submit("owner", input), reopened.submit("owner", input)]);
      expect(first.state).toBe("queued");
      expect(replay).toEqual(first);
      expect(await jobs.list("owner", ref.documentId, ref.projectId)).toEqual([first]);
      await expect(reopened.detail("other", first.id)).rejects.toMatchObject({ status: 404 });
      expect((await reopened.cancel("owner", first.id)).state).toBe("cancelled");
      const retryId = randomUUID();
      const retry = await reopened.retry("owner", first.id, retryId);
      expect(retry.state).toBe("queued");
      expect(retry.generation).toBe(first.generation + 1);
      current = { ...ref, version: 2, revisionId: "later-revision" };
      expect(await jobs.retry("owner", first.id, retryId)).toEqual(retry);
      revoked = true;
      await expect(jobs.retry("owner", first.id, retryId)).rejects.toThrow("access revoked during queue commit");
      expect((await stores.jobs.get("owner", input.id)).job).toEqual(retry);
    } finally {
      await f.close();
    }
  },
  90000,
);

test.skipIf(!enabled)(
  "MySQL editorial receipts and relational document revisions share a reserved connection and rollback boundary",
  async () => {
    const { mysqlDocumentsModule } = await import("../../src/server/database/modules/documents.js"),
      { createMySQLDocumentFeature } = await import("../../src/server/documents/mysql-feature.js"),
      { createMySQLDocumentStorage } = await import("../../src/server/documents/mysql-storage.js"),
      { mysqlDocumentEditorialSources } =
        await import("../../src/server/editorial/integration/mysql-document-source.js");
    const f = await isolatedMySQLDatabase("editorial", { max: 1 }),
      root = await mkdtemp(join(tmpdir(), "editorial-doc-mysql-"));
    try {
      await new DatabaseRegistry()
        .register(mysqlDocumentsModule)
        .register(mysqlEditorialModule)
        .upgrade(new MySQLSchemaConnection(f.sql));
      let borrowedProjectReads = 0;
      const storage = createMySQLDocumentStorage(f.sql);
      const documents = createMySQLDocumentFeature({
          sql: f.sql,
          storage,
          stateRoot: root,
          allowedRoots: [],
          async requireProject(id, reader) {
            if (id !== "project-1") throw Error("notFound");
            const [probe] = await storage.session.readConnection((active) =>
              (active ?? reader ?? f.sql).unsafe("SELECT 1 AS allowed"),
            );
            expect(probe?.allowed).toBe(1);
            if (reader) borrowedProjectReads++;
          },
        }),
        space = await documents.service.createSpace({
          projectId: "project-1",
          code: "source",
          name: "Source",
          engine: "markdown",
          theme: "default",
          sourceMode: "managed",
          locale: "en",
        }),
        original = await documents.service.createDocument({
          spaceId: space.id,
          path: "source.md",
          title: "Source",
          locale: "en",
          body: {
            schema: 1,
            format: "richtext",
            document: {
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Two  spaces." }] }],
            },
          },
        }),
        stores = editorialStores(f.sql),
        sources = mysqlDocumentEditorialSources(documents.service, documents.storage.session, stores.session),
        profile = jobSpec().profile,
        models = new Map([[profile.id, { profile, process: async () => '{"edits":[]}' }]]),
        editorial = createMySQLEditorialFeature(stores, sources, { models });
      const job = await editorial.jobs.submit("owner", {
        id: randomUUID(),
        documentId: original.document.id,
        revisionId: original.revision.id,
        profileId: profile.id,
        mode: "proofread",
      });
      const checkedAtSubmission = borrowedProjectReads;
      expect(checkedAtSubmission).toBeGreaterThan(0);
      expect(await new MySQLEditorialWorker(stores.jobs, editorial.service, sources, models).runOne()).toBe(true);
      const completed = await editorial.jobs.detail("owner", job.id);
      expect(completed.state).toBe("succeeded");
      expect(completed.proposalId).toBeTruthy();
      expect((await stores.proposals.get("owner", completed.proposalId!)).proposal.source.revisionId).toBe(
        original.revision.id,
      );
      expect(borrowedProjectReads).toBeGreaterThan(checkedAtSubmission);
      const prepared = await editorial.service.prepare("owner", {
          id: randomUUID(),
          documentId: original.document.id,
          revisionId: original.revision.id,
          mode: "spacing",
        }),
        input = { id: prepared.proposal.id, digest: prepared.digest, selected: [prepared.proposal.edits[0]!.id] };
      await f.sql.unsafe(
        "CREATE TRIGGER reject_editorial_receipt BEFORE INSERT ON panda_force_editorial_applications FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='injected receipt failure'",
      );
      await expect(editorial.service.accept("owner", input)).rejects.toThrow();
      expect((await documents.service.detail(original.document.id)).document.revision).toBe(1);
      expect(await documents.service.documents.revisions(original.document.id)).toHaveLength(1);
      expect(await stores.proposals.intent("owner", prepared.proposal.id)).not.toBeNull();
      await f.sql.unsafe("DROP TRIGGER reject_editorial_receipt");
      const accepted = await Promise.all([
        editorial.service.accept("owner", input),
        editorial.service.accept("owner", input),
      ]);
      expect(accepted[0]).toEqual(accepted[1]);
      expect((await documents.service.detail(original.document.id)).document.revision).toBe(2);
      expect((await documents.service.detail(original.document.id)).revision.content).toContain("Two spaces.");
    } finally {
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  180000,
);

test.skipIf(!enabled)(
  "MySQL proposal locks allow distinct review writes and preserve old wide writers in both directions",
  async () => {
    const f = await isolatedMySQLDatabase("editorial");
    try {
      await new DatabaseRegistry().register(mysqlEditorialModule).upgrade(new MySQLSchemaConnection(f.sql));
      const firstSession = new MySQLEditorialSession(f.sql);
      const first = new MySQLEditorialRepository(firstSession);
      const second = new MySQLEditorialRepository(new MySQLEditorialSession(f.sql));
      const a = proposal();
      const b = { ...proposal(), source: { ...ref, projectId: "project-2" } };
      for (const value of [a, b]) {
        value.edits = [{ id: "edit", path: [0], start: 0, end: 2, before: "  ", after: " ", rule: "repeatedSpaces" }];
        await first.create("owner", "request", value);
      }
      const intent = async (value: EditorialProposal): Promise<EditorialApplicationIntent> => ({
        proposalId: value.id,
        digest: (await first.get("owner", value.id)).digest,
        source: value.source,
        selected: ["edit"],
        reviewer: "owner",
        appliedAt: 10001,
      });
      const aIntent = await intent(a),
        bIntent = await intent(b);

      // Imports can contain proposals before the old mutex row is created.
      await f.sql`DELETE FROM panda_force_editorial_mutex WHERE id=1`;
      await first.proposalTransaction(a.id, () => firstSession.transaction(async () => {}));
      expect(await f.sql`SELECT id FROM panda_force_editorial_mutex WHERE id=1`).toHaveLength(1);
      const missing = randomUUID();
      await first.proposalTransaction(missing, () => firstSession.transaction(async () => {}));

      let sameProposal: Promise<EditorialApplicationIntent> | undefined;
      try {
        await whileHolding(
          (work) =>
            first.proposalTransaction(a.id, async () => {
              await first.reserve(aIntent);
              await work();
            }),
          async () => {
            expect(await settlesBefore(second.reserve(bIntent), 5000)).toEqual(bIntent);
            sameProposal = second.reserve({ ...aIntent, appliedAt: 10002 });
            void sameProposal.catch(() => {});
            expect(await settlesBefore(sameProposal, 150)).toBe("waiting");
          },
        );
      } finally {
        if (sameProposal) expect(await sameProposal).toEqual(aIntent);
      }

      // These SQL statements are the gate used by an older PandaForce instance.
      const legacy: HoldWork = (work) =>
        f.sql.begin(async (sql) => {
          await sql`INSERT INTO panda_force_editorial_mutex(id) VALUES(1) ON DUPLICATE KEY UPDATE id=id`;
          await sql`SELECT id FROM panda_force_editorial_mutex WHERE id=1 FOR UPDATE`;
          return work();
        });
      for (const [hold, contender] of [
        [legacy, (work: () => Promise<void>) => second.proposalTransaction(a.id, work)],
        [(work: () => Promise<void>) => first.proposalTransaction(a.id, work), legacy],
      ] as const) {
        let pending: Promise<void> | undefined;
        try {
          await whileHolding(hold, async () => {
            pending = contender(async () => {});
            void pending.catch(() => {});
            expect(await settlesBefore(pending, 150)).toBe("waiting");
          });
        } finally {
          await pending;
        }
      }

      await first.proposalTransaction(a.id, async () => {
        await expect(firstSession.transaction(async () => {})).rejects.toThrow("databaseWriteTransactionRequired");
        await expect(first.proposalTransaction(b.id, async () => {})).rejects.toThrow(
          "databaseWriteTransactionRequired",
        );
        expect(await first.reserve(aIntent)).toEqual(aIntent);
      });
      await firstSession.transaction(async () => expect(await first.reserve(aIntent)).toEqual(aIntent));
      await expect(first.reserve({ ...aIntent, selected: [] })).rejects.toMatchObject({ status: 409 });

      await firstSession.snapshot(async () => {
        expect((await first.get("owner", b.id)).receipt).toBeNull();
        await second.proposalTransaction(b.id, () =>
          second.apply({ ...bIntent, applied: { ...bIntent.source, version: 2 } }, JSON.stringify(bIntent.selected)),
        );
        expect((await first.get("owner", b.id)).receipt).toBeNull();
        await expect(first.reserve(aIntent)).rejects.toThrow("databaseWriteTransactionRequired");
        await expect(firstSession.transaction(async () => {})).rejects.toThrow("databaseWriteTransactionRequired");
        await expect(firstSession.run("DELETE FROM panda_force_editorial_mutex WHERE id=1")).rejects.toThrow(
          "databaseWriteTransactionRequired",
        );
        await expect(firstSession.all("DELETE FROM panda_force_editorial_mutex WHERE id=1")).rejects.toThrow(
          /read.only/i,
        );
      });
      expect(await f.sql`SELECT id FROM panda_force_editorial_mutex WHERE id=1`).toHaveLength(1);
      expect((await first.get("owner", b.id)).receipt?.applied.version).toBe(2);
    } finally {
      await f.close();
    }
  },
  90000,
);

test.skipIf(!enabled)(
  "MySQL job polling can recover and claim work during an unrelated proposal transaction",
  async () => {
    const f = await isolatedMySQLDatabase("editorial");
    try {
      await new DatabaseRegistry().register(mysqlEditorialModule).upgrade(new MySQLSchemaConnection(f.sql));
      const first = editorialStores(f.sql),
        second = editorialStores(f.sql);
      const review = proposal(),
        a = jobSpec(),
        b = jobSpec();
      await first.proposals.create("owner", "review", review);
      await first.jobs.create("owner", "job-a", a, 10000);
      await second.jobs.create("owner", "job-b", b, 10001);
      const expired = await first.jobs.claim(10002, 10);
      expect(expired?.job.id).toBe(a.id);

      let claims: Promise<Awaited<ReturnType<typeof first.jobs.claim>>[]> | undefined;
      try {
        await whileHolding(
          (work) => first.proposals.proposalTransaction(review.id, work),
          async () => {
            claims = Promise.all([first.jobs.claim(10013, 30), second.jobs.claim(10013, 30)]);
            void claims.catch(() => {});
            const result = await settlesBefore(claims, 1000);
            expect(result).not.toBe("waiting");
            if (result === "waiting") return;
            expect(result.map((claim) => claim?.job.id).sort()).toEqual([a.id, b.id].sort());
            const recovered = result.find((claim) => claim?.job.id === a.id);
            expect(recovered?.job.attempts).toBe(2);
            expect(recovered?.token).not.toBe(expired?.token);
            expect(await second.jobs.release(expired!, 10014)).toBe(false);
          },
        );
      } finally {
        await claims;
      }

      const legacy: HoldWork = (work) =>
        f.sql.begin(async (sql) => {
          await sql`INSERT INTO panda_force_editorial_mutex(id) VALUES(1) ON DUPLICATE KEY UPDATE id=id`;
          await sql`SELECT id FROM panda_force_editorial_mutex WHERE id=1 FOR UPDATE`;
          return work();
        });
      let pending: ReturnType<typeof first.jobs.claim> | undefined;
      try {
        await whileHolding(legacy, async () => {
          pending = second.jobs.claim(10014, 30);
          void pending.catch(() => {});
          expect(await settlesBefore(pending, 150)).toBe("waiting");
        });
      } finally {
        if (pending) expect(await pending).toBeNull();
      }
      let wide: Promise<void> | undefined;
      try {
        await whileHolding(
          (work) => first.session.queueTransaction(work),
          async () => {
            wide = legacy(async () => {});
            void wide.catch(() => {});
            expect(await settlesBefore(wide, 150)).toBe("waiting");
          },
        );
      } finally {
        await wide;
      }

      // Ties are ordered by insertion sequence, including when UUID order is reversed.
      const c = jobSpec("ffffffff-ffff-4fff-8fff-ffffffffffff");
      const d = jobSpec("00000000-0000-4000-8000-000000000000");
      await first.jobs.create("owner", "job-c", c, 10015);
      await second.jobs.create("owner", "job-d", d, 10015);
      expect((await first.jobs.claim(10016, 30))?.job.id).toBe(c.id);
      expect((await second.jobs.claim(10016, 30))?.job.id).toBe(d.id);
    } finally {
      await f.close();
    }
  },
  45000,
);

test.skipIf(!enabled)(
  "MySQL completion fences concurrent lease release and commits the proposal with the result",
  async () => {
    const f = await isolatedMySQLDatabase("editorial");
    try {
      await new DatabaseRegistry().register(mysqlEditorialModule).upgrade(new MySQLSchemaConnection(f.sql));
      const first = editorialStores(f.sql),
        second = editorialStores(f.sql);
      const spec = jobSpec();
      await first.jobs.create("owner", "job", spec, 20000);
      const claimed = (await first.jobs.claim(20001, 30))!;
      const proposed = proposal(spec.proposalId);
      let release: Promise<boolean> | undefined;
      let complete: ReturnType<typeof first.jobs.complete> | undefined;
      const hold: HoldWork = async (work) => {
        complete = first.jobs.complete(claimed, 20002, async () => {
          await first.proposals.create("owner", "prepared", proposed);
          await work();
          return proposed.id;
        });
        await complete;
      };
      try {
        await whileHolding(hold, async () => {
          release = second.jobs.release(claimed, 20003);
          void release.catch(() => {});
          expect(await settlesBefore(release, 150)).toBe("waiting");
        });
      } finally {
        await release;
        await complete;
      }
      expect(await release).toBe(false);
      expect((await first.jobs.get("owner", spec.id)).job).toMatchObject({
        state: "succeeded",
        proposalId: proposed.id,
      });
      expect((await second.proposals.get("owner", proposed.id)).proposal).toEqual(proposed);
    } finally {
      await f.close();
    }
  },
  30000,
);
