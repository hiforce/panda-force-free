import { test, expect } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile, readFile, readdir, rename } from "node:fs/promises";
import sharp from "sharp";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { isolatedMySQLDatabase, settlesBefore, whileHolding, type HoldWork } from "../support/mysql-database.js";
import { siteSourceProfile } from "../../src/shared/sites/profile.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlDocumentsModule } from "../../src/server/database/modules/documents.js";
import { mysqlDataMigrationModule } from "../../src/server/database/modules/migrations.js";
import { openDocumentDatabase } from "../../src/server/documents/database.js";
import { SpaceRepository } from "../../src/server/documents/space-repository.js";
import { DocumentRepository } from "../../src/server/documents/document-repository.js";
import { DocumentAssetRepository } from "../../src/server/documents/asset-repository.js";
import { DocumentPlacementRepository } from "../../src/server/documents/placements/repository.js";
import { DocumentNavigationRepository } from "../../src/server/documents/navigation/repository.js";
import { insertRevisionResources } from "../../src/server/documents/revision-resources.js";
import { createMySQLDocumentStorage } from "../../src/server/documents/mysql-storage.js";
import { createMySQLDocumentFeature } from "../../src/server/documents/mysql-feature.js";
import { createDocumentFeature } from "../../src/server/documents/feature.js";
import { richDocumentFromMarkdown } from "../../src/server/documents/rich-codec.js";
import { DocumentError } from "../../src/server/documents/errors.js";
import { importDocumentsSQLite } from "../../src/server/documents/mysql-import.js";
const enabled = !!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE;
const input = (projectId = "project-1", code = "space") => ({
  projectId,
  code,
  name: "Documents",
  engine: "markdown" as const,
  theme: "default",
  sourceMode: "managed" as const,
  locale: "en",
});
test.skipIf(!enabled)(
  "SQLite and MySQL ingest the same external image revisions through their own transactions",
  async () => {
    const database = await isolatedMySQLDatabase("ingest"),
      root = await mkdtemp(join(tmpdir(), "shared-ingestion-"));
    try {
      await new DatabaseRegistry().register(mysqlDocumentsModule).upgrade(new MySQLSchemaConnection(database.sql));
      const source = join(root, "source"),
        content = "# Imported article\n\n![Fixture](photo.png)\n\n![Same image](sub/photo.png)\n",
        image = join(source, "photo.png");
      await mkdir(source);
      await writeFile(join(source, "article.md"), content);
      const colors = await Promise.all(
        ["red", "blue"].map((background) =>
          sharp({ create: { width: 12, height: 9, channels: 3, background } })
            .png()
            .toBuffer(),
        ),
      );
      const outcomes = [];
      await mkdir(join(source, "sub"));
      await writeFile(join(source, "sub", "photo.png"), colors[0]!);
      for (const kind of ["sqlite", "mysql"] as const) {
        let allowed = true;
        const options = {
          stateRoot: join(root, kind),
          allowedRoots: [root],
          requireProject: (id: string) => {
            if (!allowed || id !== "project-1") throw new DocumentError("notFound", 404);
          },
        };
        const feature =
          kind === "sqlite"
            ? createDocumentFeature(options)
            : createMySQLDocumentFeature({
                ...options,
                sql: database.sql,
                requireProject: async (id) => options.requireProject(id),
              });
        try {
          const { service, assets } = feature;
          await writeFile(join(source, "article.md"), content);
          await rm(join(source, "moved.md"), { force: true });
          await writeFile(image, colors[0]!);
          const space = await service.createSpace({ ...input(), sourceMode: "external", sourceRoot: source });
          const first = await service.importSource(space.id);
          const docs = await service.listDocuments(space.id, "", 0);
          const id = docs.documents[0]!.id,
            original = await service.detail(id);
          const unchanged = await service.importSource(space.id);
          expect(original.revision.resources).toHaveLength(2);
          expect(new Set(original.revision.resources?.map(({ assetId }) => assetId)).size).toBe(1);
          await writeFile(image, colors[1]!);
          allowed = false;
          await expect(service.importSource(space.id)).rejects.toMatchObject({ status: 404 });
          allowed = true;
          expect((await service.detail(id)).revision.id).toBe(original.revision.id);
          const addFailure =
            kind === "sqlite"
              ? `CREATE TRIGGER reject_fixture_binding BEFORE INSERT ON document_revision_assets
              WHEN NEW.source = 'photo.png' BEGIN SELECT RAISE(ABORT, 'fixture binding failure'); END`
              : `CREATE TRIGGER reject_fixture_binding BEFORE INSERT ON panda_force_document_revision_assets
              FOR EACH ROW BEGIN IF NEW.source = 'photo.png' THEN SIGNAL SQLSTATE '45000'
              SET MESSAGE_TEXT = 'fixture binding failure'; END IF; END`;
          await feature.persistence.run(addFailure);
          try {
            await expect(service.importSource(space.id)).rejects.toThrow("fixture binding failure");
            expect((await service.detail(id)).revision.id).toBe(original.revision.id);
            expect(await assets.list(id)).toHaveLength(1);
          } finally {
            await feature.persistence.run("DROP TRIGGER reject_fixture_binding");
          }
          const refreshed = await service.importSource(space.id);
          const updated = await service.detail(id);
          const originalImage = await assets.content(original.revision.resources![0]!.assetId);
          const replacementImage = await assets.content(updated.revision.resources![0]!.assetId);
          expect(first.assets?.imported).toBe(1);
          expect(unchanged.assets?.imported).toBe(0);
          expect(refreshed.assets?.updatedDocuments).toBe(1);
          expect(updated.document.revision).toBe(2);
          expect(originalImage.bytes.equals(colors[0]!)).toBe(true);
          expect(replacementImage.bytes.equals(colors[1]!)).toBe(true);
          await rename(join(source, "article.md"), join(source, "moved.md"));
          const moved = await service.importSource(space.id);
          const retained = await service.detail(id);
          expect(moved.unchanged).toBe(1);
          expect(retained.document.path).toBe("moved.md");
          expect(retained.revision.id).toBe(updated.revision.id);
          expect(retained.revision.resources).toEqual(updated.revision.resources);
          outcomes.push({
            first,
            unchanged,
            refreshed,
            content: updated.revision.content,
            digest: updated.revision.resources![0]!.digest,
          });
        } finally {
          feature.close();
        }
      }
      expect(outcomes[0]).toEqual(outcomes[1]);
    } finally {
      await database.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  45000,
);

test.skipIf(!enabled)("library creation cleans failed and concurrent source roots on either backend", async () => {
  const database = await isolatedMySQLDatabase("libroots");
  const root = await mkdtemp(join(tmpdir(), "document-library-roots-"));
  try {
    await new DatabaseRegistry().register(mysqlDocumentsModule).upgrade(new MySQLSchemaConnection(database.sql));
    const options = { stateRoot: join(root, "sqlite"), allowedRoots: [root], requireProject: () => {} };
    const sqlite = createDocumentFeature(options);
    const mysql = createMySQLDocumentFeature({ ...options, stateRoot: join(root, "mysql"), sql: database.sql });
    try {
      sqlite.persistence.run(`CREATE TRIGGER library_failure BEFORE INSERT ON project_document_libraries
        WHEN NEW.projectId = 'failure' BEGIN SELECT RAISE(ABORT, 'fixture library failure'); END`);
      await database.sql.unsafe(`CREATE TRIGGER library_failure BEFORE INSERT ON panda_force_project_document_libraries
        FOR EACH ROW BEGIN IF NEW.projectId = 'failure' THEN SIGNAL SQLSTATE '45000'
        SET MESSAGE_TEXT = 'fixture library failure'; END IF; END`);
      expect(() => sqlite.library.ensure("failure", "en")).toThrow("fixture library failure");
      await expect(mysql.library.ensure("failure", "en")).rejects.toThrow("fixture library failure");
      expect(sqlite.library.get("failure")).toBeNull();
      expect(await mysql.library.get("failure")).toBeNull();
      expect(await readdir(join(root, "sqlite", "data", "spaces"))).toEqual([]);
      expect(await readdir(join(root, "mysql", "data", "spaces"))).toEqual([]);
      await expect(
        mysql.navigation.createFromSource(
          "fixture-owner",
          {
            id: randomUUID(),
            projectId: "failure",
            treeVersion: 0,
            parentId: null,
            title: "From source",
            locale: "en",
          },
          {
            identity: "library-failure-source",
            prepare: async () => ({ body: richDocumentFromMarkdown("Source document."), images: [] }),
          },
        ),
      ).rejects.toThrow("fixture library failure");
      expect(await mysql.library.get("failure")).toBeNull();
      expect(await readdir(join(root, "mysql", "data", "spaces"))).toEqual([]);

      const local = sqlite.library.ensure("project", "en");
      expect(sqlite.library.ensure("project", "en").id).toBe(local.id);
      const [first, second] = await Promise.all([
        mysql.library.ensure("project", "en"),
        mysql.library.ensure("project", "en"),
      ]);
      expect(first.id).toBe(second.id);
      expect(await readdir(join(root, "sqlite", "data", "spaces"))).toEqual([local.id]);
      expect(await readdir(join(root, "mysql", "data", "spaces"))).toEqual([first.id]);
      const source = {
        identity: "library-success-source",
        prepare: async () => ({ body: richDocumentFromMarkdown("Source document."), images: [] }),
      };
      const request = {
        id: randomUUID(),
        projectId: "source-success",
        treeVersion: 0,
        parentId: null,
        title: "From source",
        locale: "en",
      };
      const received = await mysql.navigation.createFromSource("fixture-owner", request, source);
      const replay = await mysql.navigation.createFromSource("fixture-owner", request, source);
      expect(replay.operation.documentId).toBe(received.operation.documentId);
      const admitted = await mysql.library.get("source-success");
      expect(admitted).not.toBeNull();
      expect((await readdir(join(root, "mysql", "data", "spaces"))).sort()).toEqual([first.id, admitted!.id].sort());
    } finally {
      sqlite.close();
      mysql.close();
    }
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(!enabled)(
  "document MySQL snapshot import retains immutable bodies, bindings, navigation receipts and active placement keys",
  async () => {
    const f = await isolatedMySQLDatabase("documents"),
      root = await mkdtemp(join(tmpdir(), "documents-mysql-")),
      source = openDocumentDatabase(join(root, "source.sqlite"));
    try {
      const spaces = new SpaceRepository(source),
        docs = new DocumentRepository(source),
        assets = new DocumentAssetRepository(source),
        placements = new DocumentPlacementRepository(source),
        navigation = new DocumentNavigationRepository(source),
        space = spaces.create(input(), "/unchanged/source"),
        target = spaces.create(input("project-1", "published"), "/unchanged/published"),
        original = docs.create(space.id, "draft.md", { title: "Original", locale: "en", content: "Immutable source" }),
        asset = assets.create({
          id: randomUUID(),
          documentId: original.document.id,
          name: "image.png",
          mime: "image/png",
          digest: "a".repeat(64),
          size: 123,
          width: 20,
          height: 10,
          alt: "Alt",
          createdAt: 1000,
        });
      insertRevisionResources(source, original.document.id, original.revision.id, [
        { source: "image.png", sourcePath: "source/image.png", assetId: asset.id, digest: asset.digest },
      ]);
      const second = docs.save(original.document.id, 1, { title: "Second", locale: "en", content: "Updated source" }),
        operationId = randomUUID();
      navigation.initialize(space.id, [{ documentId: original.document.id, parentId: null, position: 0 }]);
      const receipt = {
        id: operationId,
        documentId: original.document.id,
        affectedDocumentIds: [original.document.id],
        treeVersion: 1,
        restoredToRoot: false,
      };
      navigation.recordOperation(space.id, "owner", operationId, "request", original.document.id, receipt);
      const placement = placements.insert(
        {
          id: randomUUID(),
          projectId: "project-1",
          documentId: original.document.id,
          spaceId: target.id,
          path: "Article.md",
          locale: "en",
          revisionId: original.revision.id,
          metadata: {},
          version: 1,
          createdAt: 1000,
          updatedAt: 1000,
          deletedAt: null,
        },
        "owner",
      );
      const snapshotPath = join(root, "snapshot.sqlite");
      source.query("VACUUM INTO ?").run(snapshotPath);
      await writeFile(join(root, asset.digest), "Existing binary");
      const schema = new MySQLSchemaConnection(f.sql);
      await new DatabaseRegistry().register(mysqlDataMigrationModule).register(mysqlDocumentsModule).upgrade(schema);
      await importDocumentsSQLite({ sql: f.sql, snapshotPath, migrationId: "documents-v1" });
      await importDocumentsSQLite({ sql: f.sql, snapshotPath, migrationId: "documents-v1" });
      expect(await mysqlDocumentsModule.inspect(schema)).toEqual([]);
      const first = createMySQLDocumentStorage(f.sql),
        other = createMySQLDocumentStorage(f.sql);
      expect(await first.documents.get(original.document.id)).toEqual(docs.get(original.document.id));
      expect(await first.documents.revision(original.document.id, original.revision.id)).toEqual(
        docs.revision(original.document.id, original.revision.id),
      );
      expect(await first.assets.get(asset.id)).toEqual(asset);
      expect(await first.navigation.receipt(space.id, "owner", operationId, "request")).toEqual(receipt);
      await expect(first.navigation.receipt(space.id, "other", operationId, "request")).rejects.toMatchObject({
        status: 404,
      });
      const legacyReceipt = randomUUID();
      await first.navigation.recordOperation(space.id, "owner", legacyReceipt, "request", original.document.id);
      await expect(first.navigation.receipt(space.id, "owner", legacyReceipt, "request")).rejects.toMatchObject({
        code: "navigationConflict",
        status: 409,
      });
      await f.sql.unsafe("UPDATE panda_force_document_tree_operations SET result=? WHERE id=?", [
        "{broken",
        legacyReceipt,
      ]);
      await expect(first.navigation.receipt(space.id, "owner", legacyReceipt, "request")).rejects.toMatchObject({
        code: "sourceUnavailable",
        status: 503,
      });
      const competing = await Promise.allSettled([
        first.documents.save(original.document.id, 2, { title: "A", locale: "en", content: "A" }),
        other.documents.save(original.document.id, 2, { title: "B", locale: "en", content: "B" }),
      ]);
      expect(competing.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((await first.documents.revisions(original.document.id)).length).toBe(3);
      expect((await first.documents.revision(original.document.id, second.revision.id)).content).toBe("Updated source");
      const removed = await first.placements.remove(placement.id, 1, "owner");
      expect(removed.version).toBe(2);
      const [keys] =
        await f.sql`SELECT activePathHash,activeLocale FROM panda_force_document_placements WHERE id=${placement.id}`;
      expect(keys).toMatchObject({ activePathHash: null, activeLocale: null });
      const replacement = { ...placement, id: randomUUID(), path: "article.md" };
      await first.placements.insert(replacement, "owner");
      const conflicts = await Promise.allSettled([
        first.placements.insert({ ...placement, id: randomUUID(), path: "x.md", locale: "fr" }, "owner"),
        other.placements.insert({ ...placement, id: randomUUID(), path: "X.md", locale: "de" }, "owner"),
      ]);
      expect(conflicts.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await readFile(join(root, asset.digest), "utf8")).toBe("Existing binary");
      await first.folders.moveDocument(original.document.id, "folder/renamed.md", 3);
      expect((await first.documents.record(original.document.id)).path).toBe("folder/renamed.md");
      let permitted = true;
      const feature = createMySQLDocumentFeature({
        sql: f.sql,
        stateRoot: root,
        allowedRoots: [],
        requireProject(id) {
          if (id !== "project-1" || !permitted) throw new DocumentError("notFound", 404);
        },
      });
      const command = {
        id: randomUUID(),
        projectId: "project-1",
        treeVersion: 0,
        parentId: null,
        title: "Native async document",
        locale: "en",
      };
      const created = await feature.navigation.create("owner", command),
        replayed = await feature.navigation.create("owner", command);
      expect(replayed).toEqual(created);
      expect(created.tree.nodes).toHaveLength(1);
      const native = created.tree.nodes[0]!.document,
        library = (await feature.library.get("project-1"))!;
      const captured = await feature.snapshots.capture(library.id, "en", { documents: 10, bytes: 65536 });
      expect(captured.documents[0]!.document.id).toBe(native.id);
      const trashed = await feature.navigation.trash("owner", {
        id: randomUUID(),
        projectId: "project-1",
        treeVersion: created.tree.version,
        documentId: native.id,
        revision: 1,
      });
      expect(trashed.tree.nodes).toHaveLength(0);
      expect((await feature.navigation.trashPage("project-1")).documents).toHaveLength(1);
      const restored = await feature.navigation.restore("owner", {
        id: randomUUID(),
        projectId: "project-1",
        treeVersion: trashed.tree.version,
        documentId: native.id,
      });
      expect(restored.tree.nodes).toHaveLength(1);
      permitted = false;
      await expect(feature.service.detail(native.id)).rejects.toMatchObject({ status: 404 });
    } finally {
      source.close();
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  180000,
);

test.skipIf(!enabled)(
  "MySQL placement workflow preserves receipts, snapshots and target authorization",
  async () => {
    const f = await isolatedMySQLDatabase("placements");
    const root = await mkdtemp(join(tmpdir(), "documents-placement-mysql-"));
    try {
      await new DatabaseRegistry().register(mysqlDocumentsModule).upgrade(new MySQLSchemaConnection(f.sql));
      let permitted = true;
      const feature = createMySQLDocumentFeature({
        sql: f.sql,
        stateRoot: root,
        allowedRoots: [],
        requireProject(id) {
          if (id !== "project-1" || !permitted) throw new DocumentError("notFound", 404);
        },
      });
      const { spaces, documents, folders } = feature.storage;
      const source = await spaces.create(input("project-1", "source"), join(root, "source"));
      const target = await spaces.create({ ...input("project-1", "site"), engine: "hexo" }, join(root, "site"));
      const original = await documents.create(source.id, "draft.md", {
        title: "First",
        locale: "en",
        content: "Earlier",
      });
      const profile = siteSourceProfile({
        schema: 1,
        engine: "hexo",
        imageMode: "managed",
        localizedImages: {},
        resources: [],
        editions: { en: { title: "Site", url: "https://example.test", basePath: "/", config: {} } },
        metadataFields: ["series"],
      });
      const configured = await feature.profiles.save(target.id, profile, target.version);
      const command = {
        id: randomUUID(),
        documentId: original.document.id,
        spaceId: target.id,
        spaceVersion: configured.version,
        path: "article.md",
        locale: "en",
        revisionId: original.revision.id,
        metadata: { series: "Guides" },
      };
      const placed = await feature.placements.create(command, "owner");
      expect(await feature.placements.create(command, "retry")).toEqual(placed);
      const beforeFailedEdit = (await spaces.get(target.id)).version;
      const edit = { ...command, spaceVersion: beforeFailedEdit, version: 1, revisionId: null };
      await expect(
        feature.placements.update(placed.id, { ...edit, metadata: { unknown_field: "Reject" } }, "owner"),
      ).rejects.toMatchObject({ code: "invalidPlacementMetadata" });
      expect((await spaces.get(target.id)).version).toBe(beforeFailedEdit);
      expect(await feature.placements.get(placed.id)).toEqual(placed);
      expect((await feature.placements.history(placed.id)).map((event) => event.operation)).toEqual(["create"]);
      const latest = await documents.save(original.document.id, 1, {
        title: "Second",
        locale: "en",
        content: "Latest",
      });
      const capture = () => feature.snapshots.capture(target.id, "en", { documents: 10, bytes: 65536 });
      await expect(feature.snapshots.capture(target.id, "en", { documents: 0, bytes: 65536 })).rejects.toMatchObject({
        code: "invalidInput",
      });
      const readRevision = documents.revision;
      documents.revision = async () => {
        throw new Error("body materialized before budget check");
      };
      try {
        await expect(feature.snapshots.capture(target.id, "en", { documents: 10, bytes: 2 })).rejects.toMatchObject({
          code: "tooLarge",
        });
      } finally {
        documents.revision = readRevision;
      }
      expect((await capture()).documents[0]?.revision.id).toBe(original.revision.id);
      const updated = await feature.placements.update(placed.id, edit, "owner");
      expect(await feature.placements.update(placed.id, edit, "retry")).toEqual(updated);
      expect((await capture()).documents[0]?.revision.id).toBe(latest.revision.id);
      const independent = createMySQLDocumentStorage(f.sql).documents;
      const originalResolve = feature.placements.resolve;
      let advancedRevision: string | undefined;
      feature.placements.resolve = async (placement) => {
        const advanced = await independent.save(original.document.id, 2, {
          title: "Third",
          locale: "en",
          content: "Published during the capture",
        });
        advancedRevision = advanced.revision.id;
        return originalResolve.call(feature.placements, placement);
      };
      try {
        const selected = (await capture()).documents[0];
        expect(selected?.revision.id).toBe(latest.revision.id);
        expect(selected?.placement).toEqual({ id: placed.id, version: updated.version });
      } finally {
        feature.placements.resolve = originalResolve;
      }
      expect(advancedRevision).toBeDefined();
      expect((await capture()).documents[0]?.revision.id).toBe(advancedRevision);
      permitted = false;
      await expect(feature.placements.remove(placed.id, updated.version, "owner")).rejects.toMatchObject({
        status: 404,
      });
      permitted = true;
      expect((await feature.placements.history(placed.id)).map((event) => event.operation)).toEqual([
        "update",
        "create",
      ]);
      await folders.trash(original.document.id, 3);
      await expect(capture()).rejects.toMatchObject({ code: "placementSourceUnavailable" });
      const removed = await feature.placements.remove(placed.id, updated.version, "owner");
      expect(removed.deletedAt).not.toBeNull();
      expect((await feature.placements.history(placed.id)).map((event) => event.operation)).toEqual([
        "remove",
        "update",
        "create",
      ]);
      expect((await capture()).documents).toEqual([]);
    } finally {
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  20000,
);

test.skipIf(!enabled)(
  "MySQL space metadata writes share the legacy gate and serialize on the same space version",
  async () => {
    const f = await isolatedMySQLDatabase("doclocks");
    try {
      await new DatabaseRegistry().register(mysqlDocumentsModule).upgrade(new MySQLSchemaConnection(f.sql));
      const first = createMySQLDocumentStorage(f.sql);
      const second = createMySQLDocumentStorage(f.sql);
      const a = await first.spaces.create({ ...input("project-a"), engine: "hexo" }, "/fixture/a");
      const b = await first.spaces.create({ ...input("project-b"), engine: "hexo" }, "/fixture/b");
      const profile = siteSourceProfile({
        schema: 1,
        engine: "hexo",
        imageMode: "managed",
        localizedImages: {},
        resources: [],
        editions: { en: { title: "Test", url: "https://example.test", basePath: "/", config: {} } },
      });

      await f.sql`DELETE FROM panda_force_document_mutex WHERE id=1`;
      await first.session.spaceTransaction(a.id, () => first.session.transaction(async () => {}));
      expect(await f.sql`SELECT id FROM panda_force_document_mutex WHERE id=1`).toHaveLength(1);
      await expect(first.spaces.rename(randomUUID(), "Missing space", 1)).rejects.toMatchObject({ status: 404 });
      await expect(first.spaces.rename("", "Missing space", 1)).rejects.toMatchObject({ status: 404 });

      let sameSpace: Promise<unknown>[] = [];
      let otherSpaceMs = 0;
      let observedWaitMs = 0;
      try {
        await whileHolding(
          (work) =>
            first.session.spaceTransaction(a.id, async () => {
              await first.spaces.setTheme(a.id, "updated-theme", a.version);
              await work();
            }),
          async () => {
            const started = performance.now();
            expect(
              await settlesBefore(second.spaces.rename(b.id, "Independent rename", b.version), 5000),
            ).toMatchObject({
              id: b.id,
              name: "Independent rename",
              version: 2,
            });
            otherSpaceMs = performance.now() - started;
            const waitStarted = performance.now();
            sameSpace = [
              second.profiles.put(a.id, profile, a.version).catch((error: unknown) => error),
              second.spaces.rename(a.id, "Conflicting rename", a.version).catch((error: unknown) => error),
            ];
            expect(await Promise.all(sameSpace.map((write) => settlesBefore(write, 150)))).toEqual([
              "waiting",
              "waiting",
            ]);
            observedWaitMs = performance.now() - waitStarted;
          },
        );
      } finally {
        if (sameSpace.length)
          expect(await Promise.all(sameSpace)).toMatchObject([
            { code: "spaceConflict", status: 409 },
            { code: "conflict", status: 409 },
          ]);
      }
      console.info("MySQL space lock timing", {
        independentWriteMs: Math.round(otherSpaceMs),
        heldWriteWaitMs: Math.round(observedWaitMs),
      });

      const legacy: HoldWork = (work) =>
        f.sql.begin(async (sql) => {
          await sql`INSERT INTO panda_force_document_mutex(id) VALUES(1) ON DUPLICATE KEY UPDATE id=id`;
          await sql`SELECT id FROM panda_force_document_mutex WHERE id=1 FOR UPDATE`;
          return work();
        });
      for (const [hold, contender] of [
        [legacy, (work: () => Promise<void>) => second.session.spaceTransaction(b.id, work)],
        [(work: () => Promise<void>) => first.session.spaceTransaction(a.id, work), legacy],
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

      await first.session.spaceTransaction(a.id, async () => {
        await expect(first.session.spaceTransaction(b.id, () => {})).rejects.toThrow(
          "databaseWriteTransactionRequired",
        );
        await expect(first.session.transaction(() => {})).rejects.toThrow("databaseWriteTransactionRequired");
      });
      await expect(
        first.session.transaction(async () => {
          await first.profiles.put(a.id, profile, 2);
          expect(await first.profiles.get(a.id)).toEqual(profile);
          throw Error("rollback space metadata fixture");
        }),
      ).rejects.toThrow("rollback space metadata fixture");
      expect(await first.profiles.get(a.id)).toBeNull();
      expect(await first.spaces.get(a.id)).toMatchObject({ theme: "updated-theme", version: 2 });
      expect(await first.profiles.put(a.id, profile, 2)).toMatchObject({ version: 3 });
      await first.session.snapshot(async () => {
        await expect(first.spaces.rename(a.id, "Read-only", 3)).rejects.toThrow("databaseWriteTransactionRequired");
      });
    } finally {
      await f.close();
    }
  },
  90000,
);

test.skipIf(!enabled)(
  "MySQL folder changes and document creation in separate spaces commit independently",
  async () => {
    const f = await isolatedMySQLDatabase("folderlock");
    try {
      await new DatabaseRegistry().register(mysqlDocumentsModule).upgrade(new MySQLSchemaConnection(f.sql));
      const first = createMySQLDocumentStorage(f.sql),
        second = createMySQLDocumentStorage(f.sql);
      const a = await first.spaces.create(input("project-a"), "/fixture/a"),
        b = await first.spaces.create(input("project-b"), "/fixture/b");
      const draft = { title: "Keep revisions", locale: "en", content: "Immutable text" };
      const aFolder = await first.folders.create(a.id, "incoming"),
        aDocument = await first.documents.create(a.id, "incoming/article.md", draft);
      let sameSpace: Promise<unknown> | undefined;
      try {
        await whileHolding(
          (release) =>
            first.session.spaceTransaction(a.id, async () => {
              await first.folders.move(a.id, "incoming", "archive/drafts", aFolder.version);
              await release();
            }),
          async () => {
            const started = performance.now();
            const independentWrite = async () => {
              const folder = await second.folders.create(b.id, "notes");
              await second.documents.create(b.id, "notes/article.md", draft);
              const moved = await second.folders.move(b.id, folder.path, "retired", folder.version);
              return second.folders.remove(b.id, moved.path, moved.version);
            };
            expect(await settlesBefore(independentWrite(), 5000)).toEqual({ documents: 1 });
            expect(await second.folders.trashList(b.id)).toMatchObject([
              { title: draft.title, path: "retired/article.md", revision: 1 },
            ]);
            const independentWriteMs = Math.round(performance.now() - started);
            const waiting = performance.now();
            sameSpace = second.folders.remove(a.id, "archive/drafts", aFolder.version).catch((error: unknown) => error);
            expect(await settlesBefore(sameSpace, 150)).toBe("waiting");
            console.info("MySQL folder lock timing", {
              independentWriteMs,
              heldWriteWaitMs: Math.round(performance.now() - waiting),
            });
          },
        );
      } finally {
        if (sameSpace) expect(await sameSpace).toMatchObject({ code: "conflict", status: 409 });
      }

      const moved = (await first.folders.list(a.id)).find(({ path }) => path === "archive/drafts")!;
      expect(moved).toMatchObject({ id: aFolder.id, version: 2 });
      expect(await first.documents.get(aDocument.document.id)).toMatchObject({
        document: { path: "archive/drafts/article.md", revision: 1 },
        revision: { content: draft.content },
      });
      await expect(
        first.session.spaceTransaction(a.id, async () => {
          expect(await first.folders.remove(a.id, moved.path, moved.version)).toEqual({ documents: 1 });
          throw Error("rollback folder removal");
        }),
      ).rejects.toThrow("rollback folder removal");
      expect(await first.folders.list(a.id)).toContainEqual(moved);
      expect(await first.folders.trashList(a.id)).toEqual([]);
    } finally {
      await f.close();
    }
  },
  90000,
);

test.skipIf(!enabled)(
  "MySQL project trees reconcile legacy writes independently and serialize access to the same space",
  async () => {
    const f = await isolatedMySQLDatabase("treelocks"),
      root = await mkdtemp(join(tmpdir(), "mysql-tree-locks-"));
    try {
      await new DatabaseRegistry().register(mysqlDocumentsModule).upgrade(new MySQLSchemaConnection(f.sql));
      let alphaAllowed = true;
      const feature = createMySQLDocumentFeature({
        sql: f.sql,
        stateRoot: root,
        allowedRoots: [],
        requireProject(project) {
          if (project === "alpha" && !alphaAllowed) throw new DocumentError("notFound", 404);
        },
      });
      const { storage, library, navigation } = feature;
      const blocker = createMySQLDocumentStorage(f.sql);
      const alpha = await library.ensure("alpha", "en"),
        beta = await library.ensure("beta", "en"),
        gamma = await library.ensure("gamma", "en");
      const draft = { title: "Keep revisions", locale: "en", content: "Immutable text" };
      await storage.folders.create(beta.id, "incoming/archive");
      const original = await storage.documents.create(beta.id, "incoming/archive/article.md", draft);
      await storage.folders.create(gamma.id, "family");
      const child = await storage.documents.create(gamma.id, "family/child.md", draft);
      const before = await navigation.tree("gamma"),
        parent = before.nodes.find(({ documentId }) => documentId !== child.document.id)!;
      await storage.folders.trash(parent.documentId, parent.document.revision);

      const operationId = randomUUID();
      let sameSpace: Promise<unknown>[] = [];
      let wideWrite: ReturnType<typeof navigation.create> | undefined;
      try {
        await whileHolding(
          (release) => blocker.session.spaceTransaction(alpha.id, release),
          async () => {
            sameSpace = [
              navigation.tree("alpha").catch((error: unknown) => error),
              navigation.trashPage("alpha").catch((error: unknown) => error),
            ];
            expect(await Promise.all(sameSpace.map((request) => settlesBefore(request, 150)))).toEqual([
              "waiting",
              "waiting",
            ]);
            alphaAllowed = false;

            const started = performance.now();
            const betaTree = await settlesBefore(navigation.tree("beta"), 5000);
            expect(betaTree).toMatchObject({ version: 1 });
            if (betaTree === "waiting") throw Error("Independent tree initialization was blocked");
            expect(betaTree.nodes).toHaveLength(3);
            expect(betaTree.nodes.find(({ documentId }) => documentId === original.document.id)?.parentId).toBe(
              betaTree.nodes.find(({ document }) => document.title === "archive")?.documentId,
            );
            expect(await settlesBefore(navigation.trashPage("gamma"), 5000)).toMatchObject({
              documents: [{ document: { id: parent.documentId }, subtreeCount: 1 }],
              nextCursor: null,
            });
            console.info("MySQL tree lock timing", {
              independentReconciliationMs: Math.round(performance.now() - started),
            });
            wideWrite = navigation.create("owner", {
              id: operationId,
              projectId: "beta",
              treeVersion: betaTree.version,
              parentId: null,
              title: "Wide receipt",
              locale: "en",
            });
            void wideWrite.catch(() => {});
            expect(await settlesBefore(wideWrite, 150)).toBe("waiting");
          },
        );
      } finally {
        if (sameSpace.length)
          expect(await Promise.all(sameSpace)).toMatchObject([
            { code: "notFound", status: 404 },
            { code: "notFound", status: 404 },
          ]);
      }
      expect(await wideWrite).toMatchObject({ operation: { id: operationId } });
      expect(await blocker.navigation.version(alpha.id)).toBeNull();
      expect(await navigation.tree("gamma")).toMatchObject({
        version: before.version + 1,
        nodes: [{ documentId: child.document.id, parentId: null }],
      });
      expect(await blocker.documents.get(original.document.id)).toMatchObject({
        revision: { content: draft.content, number: 1 },
      });
      const restored = await navigation.restore("owner", {
        id: randomUUID(),
        projectId: "gamma",
        treeVersion: before.version + 1,
        documentId: parent.documentId,
      });
      expect(restored.tree.nodes.map(({ documentId }) => documentId)).toContain(parent.documentId);
      expect((await navigation.trashPage("gamma")).documents).toEqual([]);

      await expect(
        navigation.create("owner", {
          id: operationId,
          projectId: "gamma",
          treeVersion: restored.tree.version,
          parentId: null,
          title: "Cross-project replay",
          locale: "en",
        }),
      ).rejects.toMatchObject({ status: 404 });
      const empty = await navigation.tree("uninitialized");
      expect(empty).toEqual({ projectId: "uninitialized", version: 0, nodes: [] });
      expect(await navigation.trashPage("uninitialized")).toEqual({ documents: [], nextCursor: null });
    } finally {
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  90000,
);

test.skipIf(!enabled)(
  "MySQL tree reconciliation discards obsolete lock hints and rolls back a failed conversion",
  async () => {
    const f = await isolatedMySQLDatabase("treeremap"),
      root = await mkdtemp(join(tmpdir(), "mysql-tree-remap-"));
    try {
      await new DatabaseRegistry().register(mysqlDocumentsModule).upgrade(new MySQLSchemaConnection(f.sql));
      const { library, navigation, storage } = createMySQLDocumentFeature({
        sql: f.sql,
        stateRoot: root,
        allowedRoots: [],
        requireProject() {},
      });
      const old = await library.ensure("alpha", "en");
      const writer = createMySQLDocumentStorage(f.sql);
      const current = await writer.spaces.create(input("alpha", "replacement"), "/fixture/current");
      const other = await writer.spaces.create(input("beta"), "/fixture/other");
      await writer.folders.create(old.id, "obsolete");
      await writer.folders.create(current.id, "current");
      await writer.folders.create(other.id, "private");
      const replaceMapping = (spaceId: string) =>
        writer.session.transaction(() =>
          writer.session.run("UPDATE panda_force_project_document_libraries SET spaceId=? WHERE projectId=?", [
            spaceId,
            "alpha",
          ]),
        );
      const observed = Promise.withResolvers<string | null>(),
        resume = Promise.withResolvers<void>();
      const spaceId = storage.library.spaceId.bind(storage.library);
      let waiting = true;
      storage.library.spaceId = async (project) => {
        const id = await spaceId(project);
        if (waiting) {
          waiting = false;
          observed.resolve(id);
          await resume.promise;
        }
        return id;
      };
      const reading = navigation.tree("alpha");
      void reading.catch(() => {});
      try {
        expect(await settlesBefore(observed.promise, 5000)).toBe(old.id);
        await replaceMapping(current.id);
      } finally {
        resume.resolve();
      }
      expect((await reading).nodes.map(({ document }) => document.title)).toEqual(["current"]);
      expect(await writer.navigation.version(old.id)).toBeNull();
      expect(await writer.documents.list(old.id)).toMatchObject({ total: 0 });

      await replaceMapping(other.id);
      await expect(navigation.trashPage("alpha")).rejects.toMatchObject({ code: "notFound", status: 404 });
      expect(await writer.navigation.version(other.id)).toBeNull();
      await replaceMapping(randomUUID());
      await expect(navigation.tree("alpha")).rejects.toMatchObject({ code: "notFound", status: 404 });
      await replaceMapping(old.id);

      const initialize = storage.navigation.initialize.bind(storage.navigation);
      storage.navigation.initialize = async (id, placements) => {
        await initialize(id, placements);
        throw Error("simulated failure after initial tree writes");
      };
      await expect(navigation.tree("alpha")).rejects.toThrow("simulated failure after initial tree writes");
      expect(await writer.navigation.version(old.id)).toBeNull();
      expect(await writer.navigation.origins(old.id)).toEqual(new Map());
      expect(await writer.documents.list(old.id)).toMatchObject({ total: 0 });
    } finally {
      await f.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  90000,
);

test.skipIf(!enabled)(
  "MySQL writes a stable revision when another caller changes the draft between writes",
  async () => {
    const f = await isolatedMySQLDatabase("revsnap");
    try {
      await new DatabaseRegistry().register(mysqlDocumentsModule).upgrade(new MySQLSchemaConnection(f.sql));
      const storage = createMySQLDocumentStorage(f.sql);
      const space = await storage.spaces.create(input(), "/fixture");
      const draft = {
        title: "Original",
        locale: "en",
        content: "Original text",
        body: richDocumentFromMarkdown("Original text"),
      };
      const accepted = structuredClone(draft);
      const run = storage.session.run.bind(storage.session);
      storage.session.run = async (statement, values) => {
        const result = await run(statement, values);
        if (statement.startsWith("INSERT INTO panda_force_documents(")) {
          draft.title = "Another draft";
          draft.content = "Another text";
          draft.body.document.content = richDocumentFromMarkdown("Another text").document.content;
        }
        return result;
      };
      const { document, revision } = await storage.documents.create(space.id, "snapshot.md", draft);
      expect(draft.title).toBe("Another draft");
      expect(document.title).toBe(accepted.title);
      expect(revision).toMatchObject({ title: accepted.title, content: accepted.content, body: accepted.body });
      expect(revision.contentHash).toBe(document.contentHash);
    } finally {
      await f.close();
    }
  },
);
