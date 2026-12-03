import { MySQLVariantRepository } from "../../src/server/publishing/mysql-variant-repository.js";
import { VariantService } from "../../src/server/publishing/variant-service.js";
import { builtinFormats } from "../../src/server/publishing/adapters/builtin-formats.js";
import { randomUUID, createHash } from "node:crypto";
import { sourceStageRequest } from "../../src/shared/packages/stages/input.js";
import { sourceLimits } from "../../src/shared/packages/sources/contracts.js";
import { MySQLSourceStages } from "../../src/server/packages/staging/mysql.js";
import { verifyMySQLExtensionParity } from "../support/mysql-extensions-parity.js";
import { test, expect } from "bun:test";
import { isolatedMySQLDatabase } from "../support/mysql-database.js";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlDataMigrationModule } from "../../src/server/database/modules/migrations.js";
import { mysqlPluginsModule } from "../../src/server/database/modules/plugins.js";
import { mysqlTemplatesModule } from "../../src/server/database/modules/templates.js";
import { mysqlPackageSourcesModule } from "../../src/server/database/modules/package-sources.js";
import { mysqlBuildsModule } from "../../src/server/database/modules/builds.js";
import { mysqlPublishingModule } from "../../src/server/database/modules/publishing.js";

import { exampleThemePackage } from "../support/theme-package.mjs";
import { verifyPluginPackage } from "../../src/shared/plugins/package.js";
import { pluginExportPermissions, type PluginExportRef } from "../../src/shared/plugins/exports.js";
import type { PluginRegistryStore } from "../../src/server/plugins/ports.js";
import type { CompatibleStore } from "../../src/server/packages/mysql-ledger.js";
import { openPluginDatabase } from "../../src/server/plugins/storage/database.js";
import { SqlitePluginRegistry } from "../../src/server/plugins/storage/repository.js";
import { MySQLPluginRegistry } from "../../src/server/plugins/storage/mysql.js";

async function verifyPluginRegistryTransitions(
  store: CompatibleStore<PluginRegistryStore>,
  failAudit: () => void | Promise<void>,
  restoreAudit: () => void | Promise<void>,
  verifyEmptyHeads: () => void | Promise<void>,
) {
  const first = await verifyPluginPackage(exampleThemePackage("1.0.0"));
  const second = await verifyPluginPackage(exampleThemePackage("2.0.0"));
  const from = first.package.manifest,
    to = second.package.manifest;
  const paper: PluginExportRef = { kind: "channel-template", id: "paper" };
  const journal: PluginExportRef = { kind: "site-theme", id: "journal" };
  const mutation = (expectedRevision: number) => ({ expectedRevision, now: expectedRevision + 1, actor: "owner" });
  const installOld = () =>
    store.install(from, first.digest, [paper], pluginExportPermissions(from, [paper]), mutation(0));

  const empty = { revision: 0, packages: [] };
  expect(await store.snapshot()).toEqual(empty);
  await failAudit();
  try {
    await expect(Promise.resolve().then(installOld)).rejects.toThrow("fixture audit rejected");
    expect(await store.snapshot()).toEqual(empty);
    expect(await store.audit()).toEqual([]);
    await verifyEmptyHeads();
  } finally {
    await restoreAudit();
  }
  expect(await installOld()).toMatchObject({ active: true, grants: ["content:templates"] });
  await store.setEnabled(from.id, from.version, false, mutation(1));
  await store.install(to, second.digest, [paper], pluginExportPermissions(to, [paper]), mutation(2));

  const reviewed = pluginExportPermissions(from, [journal]);
  const supplemented = await store.install(from, first.digest, [journal], reviewed, mutation(3));
  expect(supplemented).toMatchObject({
    active: false,
    enabled: false,
    grants: [...reviewed, "content:templates"].sort(),
  });
  expect(supplemented.exports.find((item) => item.id === journal.id)).toMatchObject({ enabled: true, active: false });
  expect((await store.get(to.id, to.version)).active).toBe(true);
  await expect(
    Promise.resolve().then(() => store.activateExport(from.id, from.version, journal, mutation(4))),
  ).rejects.toThrow("packageDisabled");

  const enabled = await store.setEnabled(from.id, from.version, true, mutation(4));
  expect(enabled.active).toBe(false);
  expect(enabled.exports.every((item) => !item.active)).toBe(true);
  const exportActive = await store.activateExport(from.id, from.version, journal, mutation(5));
  expect(exportActive.active).toBe(false);
  expect(exportActive.exports.find((item) => item.id === journal.id)?.active).toBe(true);
  expect((await store.get(to.id, to.version)).active).toBe(true);

  const disabledExport = await store.setExportEnabled(from.id, from.version, journal, false, mutation(6));
  expect(disabledExport.exports.find((item) => item.id === journal.id)).toMatchObject({
    enabled: false,
    active: false,
  });
  const changedAudit = await store.audit();
  expect(await store.setExportEnabled(from.id, from.version, journal, false, mutation(7))).toEqual(disabledExport);
  expect(await store.audit()).toEqual(changedAudit);
  const reenabledExport = await store.setExportEnabled(from.id, from.version, journal, true, mutation(7));
  expect(reenabledExport.exports.find((item) => item.id === journal.id)).toMatchObject({
    enabled: true,
    active: false,
  });
  expect((await store.get(to.id, to.version)).active).toBe(true);

  await store.activate(from.id, from.version, mutation(8));
  await store.setEnabled(from.id, from.version, false, mutation(9));
  const result = await store.snapshot();
  expect(result.revision).toBe(10);
  expect(result.packages.every((pkg) => !pkg.active && pkg.exports.every((entry) => !entry.active))).toBe(true);
  expect((await store.audit()).map((entry) => entry.action)).toEqual([
    "install",
    "disable",
    "install",
    "install",
    "enable",
    "exports",
    "exports",
    "exports",
    "activate",
    "disable",
  ]);
}

test("SQLite plugin registry transitions share export policy and roll back audit failure", async () => {
  const database = openPluginDatabase(":memory:");
  try {
    await verifyPluginRegistryTransitions(
      new SqlitePluginRegistry(database),
      () => {
        database.exec(
          "CREATE TRIGGER reject_plugin_audit BEFORE INSERT ON plugin_audit BEGIN SELECT RAISE(ABORT, 'fixture audit rejected'); END",
        );
      },
      () => {
        database.exec("DROP TRIGGER reject_plugin_audit");
      },
      () => {
        expect(database.query("SELECT * FROM plugin_heads").all()).toEqual([]);
        expect(database.query("SELECT * FROM plugin_exports").all()).toEqual([]);
        expect(database.query("SELECT * FROM plugin_export_heads").all()).toEqual([]);
      },
    );
  } finally {
    database.close();
  }
});

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "MySQL plugin registry transitions share export policy and roll back audit failure on one connection",
  async () => {
    const fixture = await isolatedMySQLDatabase("pluginreg", { max: 1 });
    try {
      const registry = new DatabaseRegistry();
      registry.register(mysqlPluginsModule);
      expect(await registry.upgrade(new MySQLSchemaConnection(fixture.sql))).toEqual([]);
      await verifyPluginRegistryTransitions(
        new MySQLPluginRegistry(fixture.sql),
        async () => {
          await fixture.sql.unsafe(
            "CREATE TRIGGER reject_plugin_audit BEFORE INSERT ON panda_force_plugin_audit FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture audit rejected'",
          );
        },
        async () => {
          await fixture.sql.unsafe("DROP TRIGGER reject_plugin_audit");
        },
        async () => {
          expect(await fixture.sql.unsafe("SELECT * FROM panda_force_plugin_registry")).toEqual([]);
          expect(await fixture.sql.unsafe("SELECT * FROM panda_force_plugin_heads")).toEqual([]);
          expect(await fixture.sql.unsafe("SELECT * FROM panda_force_plugin_exports")).toEqual([]);
          expect(await fixture.sql.unsafe("SELECT * FROM panda_force_plugin_export_heads")).toEqual([]);
        },
      );
    } finally {
      await fixture.close();
    }
  },
  30000,
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "extension MySQL schemas and frozen imports preserve grants, drafts, leases, versions, builds and publication reviews",
  async () => {
    const fixture = await isolatedMySQLDatabase("extension", { max: 1 });
    try {
      const registry = new DatabaseRegistry();
      for (const module of [
        mysqlDataMigrationModule,
        mysqlPluginsModule,
        mysqlTemplatesModule,
        mysqlPackageSourcesModule,
        mysqlBuildsModule,
        mysqlPublishingModule,
      ])
        registry.register(module);
      const connection = new MySQLSchemaConnection(fixture.sql);
      expect(await registry.upgrade(connection)).toEqual([]);
      expect(await registry.upgrade(connection)).toEqual([]);
      await verifyMySQLExtensionParity(fixture.sql);
    } finally {
      await fixture.close();
    }
  },
  360000,
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "source stages serialize replay and competing leases on independent native stores",
  async () => {
    const fixture = await isolatedMySQLDatabase("stagecas");
    try {
      for (const step of mysqlPackageSourcesModule.migrations.mysql![0]!.steps)
        if (step.id.startsWith("panda_force_package_source_") || step.id === "panda_force_package_stages_guard")
          await fixture.sql.unsafe(step.sql);
      const first = new MySQLSourceStages(fixture.sql),
        second = new MySQLSourceStages(fixture.sql),
        request = sourceStageRequest({
          source: { kind: "github", repository: "https://github.com/example/repository", ref: "main", root: "" },
          selected: ["README.md"],
        }),
        creation = {
          actor: "owner",
          id: randomUUID(),
          operationId: randomUUID(),
          purpose: "templates" as const,
          request,
          limits: sourceLimits(),
          fingerprint: createHash("sha256")
            .update(JSON.stringify({ purpose: "templates", request }))
            .digest("hex"),
          reservedBytes: 100,
          now: 1,
        };
      let prepared = 0;
      const admissions = await Promise.all([
        first.create(creation, () => {
          prepared++;
        }),
        second.create(creation, () => {
          prepared++;
        }),
      ]);
      expect(admissions[0]).toEqual(admissions[1]);
      expect(prepared).toBe(1);
      const results = await Promise.allSettled(
        Array.from({ length: 20 }, (_, index) => (index % 2 ? first : second).claim("owner", creation.id, 1, 2, 100)),
      );
      expect(results.filter((value) => value.status === "fulfilled")).toHaveLength(1);
      for (const result of results)
        if (result.status === "rejected") expect(result.reason.message).toBe("stageConflict");
      expect((await first.events("owner", creation.id)).map((event) => event.revision)).toEqual([1, 2]);
    } finally {
      await fixture.close();
    }
  },
  60000,
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "source stage guard namespaces preserve global capacity and roll back metadata when events cannot commit",
  async () => {
    const fixture = await isolatedMySQLDatabase("stageowner");
    try {
      const registry = new DatabaseRegistry();
      registry.register(mysqlPackageSourcesModule);
      expect(await registry.upgrade(new MySQLSchemaConnection(fixture.sql))).toEqual([]);
      const capacity = { ownerBytes: 100, globalBytes: 100, ownerItems: 1, globalItems: 1 };
      const a = new MySQLSourceStages(fixture.sql, capacity);
      const b = new MySQLSourceStages(fixture.sql, capacity);
      const theme = new MySQLSourceStages(fixture.sql, capacity, "native_theme");
      const slides = new MySQLSourceStages(fixture.sql, capacity, "native_slides");
      const request = sourceStageRequest({
        source: { kind: "github", repository: "https://github.com/example/repository", ref: "main", root: "" },
        selected: ["README.md"],
      });
      const makeStage = (actor: string, purpose: "templates" | "skills") => ({
        actor,
        id: randomUUID(),
        operationId: randomUUID(),
        purpose,
        request,
        limits: sourceLimits(),
        fingerprint: createHash("sha256").update(JSON.stringify({ purpose, request })).digest("hex"),
        reservedBytes: 100,
        now: 1,
      });
      const first = makeStage("first-owner", "templates");
      const second = makeStage("second-owner", "skills");
      let preparations = 0;
      const prepare = () => {
        preparations++;
      };
      const contenders = [first, second];
      const replies = await Promise.allSettled([a.create(first, prepare), b.create(second, prepare)]);
      const winnerIndex = replies.findIndex((reply) => reply.status === "fulfilled");
      expect(winnerIndex).toBeGreaterThanOrEqual(0);
      const winner = contenders[winnerIndex]!;
      const loser = contenders[1 - winnerIndex]!;
      expect(replies[1 - winnerIndex]).toMatchObject({
        status: "rejected",
        reason: { code: "stageCapacity" },
      });
      expect(preparations).toBe(1);
      expect(await b.create(winner, prepare)).toEqual(await a.read(winner.actor, winner.id));
      expect(preparations).toBe(1);
      const otherPurpose = makeStage(winner.actor, winner.purpose === "skills" ? "templates" : "skills");
      await expect(b.create({ ...otherPurpose, operationId: winner.operationId }, prepare)).rejects.toMatchObject({
        code: "stageConflict",
      });
      await expect(a.read(loser.actor, winner.id)).rejects.toMatchObject({ code: "stageNotFound" });

      expect(await theme.operation(winner.actor, winner.operationId)).toBeNull();
      expect(await slides.operation(winner.actor, winner.operationId)).toBeNull();
      const themed = await theme.create(winner, prepare);
      expect(themed.id).toBe(winner.id);

      const failEvents = () =>
        fixture.sql.unsafe(
          "CREATE TRIGGER reject_fixture_stage_event BEFORE INSERT ON panda_force_native_slides_source_stage_events FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='stage_event_fixture'",
        );
      const allowEvents = () => fixture.sql.unsafe("DROP TRIGGER reject_fixture_stage_event");
      await failEvents();
      await expect(slides.create(winner, prepare)).rejects.toThrow("stage_event_fixture");
      expect(await slides.operation(winner.actor, winner.operationId)).toBeNull();
      await allowEvents();
      const slide = await slides.create(winner, prepare);
      expect(slide.id).toBe(winner.id);
      await failEvents();
      await expect(slides.claim(winner.actor, winner.id, 1, 2, 100)).rejects.toThrow("stage_event_fixture");
      expect(await slides.read(winner.actor, winner.id)).toEqual(slide);
      expect((await slides.events(winner.actor, winner.id)).map((event) => event.revision)).toEqual([1]);
      await allowEvents();
      expect((await slides.claim(winner.actor, winner.id, 1, 2, 100)).stage.revision).toBe(2);

      const removal = await a.removing(winner.actor, winner.id, 1, 3);
      await expect(b.create(loser, prepare)).rejects.toMatchObject({ code: "stageCapacity" });
      await a.removed(winner.actor, winner.id, removal.revision, 4);
      expect((await b.create(loser, prepare)).id).toBe(loser.id);
      expect((await a.events(winner.actor, winner.id)).map((event) => event.state)).toEqual([
        "reserved",
        "removing",
        "removed",
      ]);
      expect((await theme.read(winner.actor, winner.id)).revision).toBe(1);
    } finally {
      await fixture.close();
    }
  },
  60000,
);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "publication review retries preserve accepted content and append audit receipts",
  async () => {
    const fixture = await isolatedMySQLDatabase("reviewcas");
    try {
      for (const migration of mysqlPublishingModule.migrations.mysql!)
        for (const step of migration.steps) await fixture.sql.unsafe(step.sql);
      const repository = new MySQLVariantRepository(fixture.sql),
        sources = {
          authorize: () => () => {},
          current: () => ({ revisionId: "revision" }),
          revision: () => ({
            documentId: "doc",
            revisionId: "revision",
            title: "Article",
            locale: "en",
            engine: "markdown" as const,
            content: "Accepted content.",
          }),
        },
        service = new VariantService(repository, sources, builtinFormats()),
        prepared = await service.prepare({
          documentId: "doc",
          revisionId: "revision",
          mode: "format",
          format: "html",
          templateId: "technical",
        }),
        reviewed = await service.review(
          prepared.variant.id,
          {
            digest: prepared.digest,
            acceptedIssues: prepared.variant.issues.map((issue) => `${issue.blockId}:${issue.code}`),
          },
          "owner",
        );
      expect(await repository.review(prepared.variant.id, reviewed.review!)).toEqual(reviewed.review!);
      expect((await service.detail(prepared.variant.id)).variant).toEqual(prepared.variant);
      expect(
        Number(
          (
            await fixture.sql`SELECT COUNT(*) n FROM panda_force_publication_reviews WHERE variantId=${prepared.variant.id}`
          )[0].n,
        ),
      ).toBe(2);
    } finally {
      await fixture.close();
    }
  },
  60000,
);
