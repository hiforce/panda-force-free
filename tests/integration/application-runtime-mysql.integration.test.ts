import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import {
  applicationDatabaseModules,
  createApplicationDatabaseRegistry,
} from "../../src/server/application/database/application-registry.js";
import { databaseConfiguration } from "../../src/server/database/config.js";
import { DatabaseManagementState } from "../../src/server/application/database/management/state.js";
import {
  activateApplicationDatabase,
  claimApplicationDatabase,
  databaseTargetHash,
} from "../../src/server/application/database/migration/activation.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { migrationChecksum } from "../../src/server/database/registry.js";
import { mysqlModelModule } from "../../src/server/database/mysql-model.js";
import { identityMySQLModels, mysqlIdentityModule } from "../../src/server/database/modules/identity.js";
import { creationMySQLModels, mysqlCreationModule } from "../../src/server/database/modules/creation.js";
import { applicationMySQLRuntimeBindings } from "../../src/server/application/database/runtime-bindings.js";
import { createAppFixture } from "../support/app-fixture.mjs";
import { isolatedMySQLDatabase, settlesBefore, whileHolding } from "../support/mysql-database.js";

const guarded = test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE);
async function sqliteFiles(root: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) result.push(...(await sqliteFiles(path)));
    else if (entry.name.endsWith(".sqlite")) result.push(path);
  }
  return result;
}

test("default main keeps SQLite project reservations and browser metadata responses usable", async () => {
  const app = await createAppFixture();
  try {
    const setup = await fetch(app.base + "/api/auth/setup", {
      method: "POST",
      headers: { ...app.headers, Origin: app.base, "content-type": "application/json" },
      body: JSON.stringify({ username: "runtime-owner" }),
    });
    expect(setup.status).toBe(200);
    const initial = await fetch(app.base + "/api/projects", { headers: app.headers });
    expect(initial.status).toBe(200);
    const snapshot = await initial.json();
    expect(Array.isArray(snapshot.projects)).toBe(true);
    const response = await fetch(app.base + "/api/projects", {
      method: "POST",
      headers: { ...app.headers, "content-type": "application/json" },
      body: JSON.stringify({
        code: "runtime-default",
        name: "Runtime default",
        revision: snapshot.revision,
        operationId: randomUUID(),
      }),
    });
    expect(response.status).toBe(201);
    expect((await response.json()).projects[0].code).toBe("runtime-default");
    expect((await sqliteFiles(join(app.dir, "panda-state"))).some((path) => path.endsWith("projects.sqlite"))).toBe(
      true,
    );
  } finally {
    await app.dispose();
  }
}, 120000);

guarded(
  "activated native main upgrades original identity and creation schemas while preserving history and trusted bindings",
  async () => {
    const database = await isolatedMySQLDatabase("runtime");
    let app: Awaited<ReturnType<typeof createAppFixture>> | undefined;
    try {
      expect([...applicationMySQLRuntimeBindings].sort()).toEqual([...applicationDatabaseModules].sort());
      const registry = createApplicationDatabaseRegistry(),
        schema = new MySQLSchemaConnection(database.sql);
      registry.assertCutoverReady("mysql", "sqlite");
      const ready = { readWrite: true, importFrom: ["sqlite"] as const };
      const previous = createApplicationDatabaseRegistry(
        [
          { module: mysqlIdentityModule, models: identityMySQLModels },
          { module: mysqlCreationModule, models: creationMySQLModels },
        ].map(({ module, models }) => {
          const established = module.migrations.mysql[0]!;
          const tables = new Set(established.steps.map((step) => step.id));
          const fixture = mysqlModelModule(
            module.id,
            models.filter((model) => tables.has(model.name)),
            ready,
          );
          expect(migrationChecksum(module.id, fixture.migrations.mysql![0]!)).toBe(
            migrationChecksum(module.id, established),
          );
          return fixture;
        }),
      );
      await previous.upgrade(schema);
      expect(await previous.inspect(schema)).toEqual([]);
      const originalIdentity = await schema.history("identity", 1),
        originalCreation = await schema.history("creation", 1);
      const input = await Bun.file(process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE!).json(),
        target = String((await database.sql.unsafe("SELECT DATABASE() selected"))[0].selected),
        config = databaseConfiguration({
          schema: 1,
          driver: "mysql",
          mysql: {
            hostname: input.hostname,
            port: input.port,
            database: target,
            username: input.username,
            password: input.password,
            tls:
              input.tls === false
                ? { mode: "disabled" }
                : {
                    mode: "verify",
                    caFile: join(
                      dirname(process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE!),
                      "mysql-tls",
                      "server-cert.pem",
                    ),
                  },
            max: 2,
            connectionTimeout: 5,
            idleTimeout: 5,
          },
        });
      if (config.driver !== "mysql") throw Error("Expected native fixture configuration");
      app = await createAppFixture({
        startupTimeoutMs: 120000,
        prepareState: async ({ stateRoot }) => {
          const state = new DatabaseManagementState(stateRoot),
            installation = await state.installation(false),
            activation = {
              schema: 1 as const,
              installationId: installation.id,
              operationId: randomUUID(),
              targetHash: databaseTargetHash(config),
            };
          await claimApplicationDatabase(database.sql, activation);
          await activateApplicationDatabase({ sql: database.sql, state, activation, config });
        },
      });
      expect(await registry.inspect(schema)).toEqual([]);
      expect(await schema.history("identity", 1)).toEqual(originalIdentity);
      expect(await schema.history("creation", 1)).toEqual(originalCreation);
      expect((await schema.history("identity", 2))?.state).toBe("complete");
      expect((await schema.history("creation", 2))?.state).toBe("complete");
      const call = async (path: string, body?: unknown) => {
        const response = await fetch(app!.base + path, {
          method: body === undefined ? "GET" : "POST",
          headers: { ...app!.headers, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, value: await response.json() };
      };
      expect((await call("/api/auth/setup", { username: "runtime-owner" })).status).toBe(200);
      const before = await call("/api/projects");
      expect(before.status).toBe(200);
      const created = await call("/api/projects", {
        code: "runtime-native",
        name: "Runtime native",
        revision: before.value.revision,
        operationId: randomUUID(),
      });
      expect(created.status).toBe(201);
      expect(created.value.projects[0].workspace.state).toBe("ready");
      const stored = await database.sql.unsafe(
        "SELECT p.id,w.state,d.storage,g.role FROM panda_force_projects p JOIN panda_force_project_workspaces w ON w.projectId=p.id JOIN panda_force_project_document_storage d ON d.project_id=p.id JOIN panda_force_content_access_grants g ON g.project=p.id WHERE p.code='runtime-native'",
      );
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ state: "ready", storage: "files", role: "contributor" });
      expect(
        await database.sql.unsafe("SELECT id FROM panda_force_identity_credentials WHERE id='administrator'"),
      ).toHaveLength(1);
      expect((await call("/api/projects")).value.projects[0].id).toBe(stored[0].id);
      const legacy: { project: string; space: string }[] = [];
      for (const code of ["legacy-alpha", "legacy-beta", "legacy-gamma"]) {
        const snapshot = (await call("/api/projects")).value;
        const added = await call("/api/projects", {
          code,
          name: code,
          revision: snapshot.revision,
          operationId: randomUUID(),
        });
        expect(added.status).toBe(201);
        const project = String(added.value.projects.find((item: { code: string }) => item.code === code).id);
        await database.sql.unsafe("DELETE FROM panda_force_project_document_storage WHERE project_id=?", [project]);
        expect((await call("/api/project-documents/folders", { projectId: project, path: "legacy" })).status).toBe(200);
        const [mapping] = await database.sql.unsafe(
          "SELECT spaceId FROM panda_force_project_document_libraries WHERE projectId=?",
          [project],
        );
        legacy.push({ project, space: String(mapping.spaceId) });
      }
      const [alpha, beta, gamma] = legacy as [
        (typeof legacy)[number],
        (typeof legacy)[number],
        (typeof legacy)[number],
      ];
      const tree = (project: string) => call("/api/project-document-tree?project=" + project);
      const trash = (project: string) => call("/api/project-document-tree/trash?project=" + project);
      let held: ReturnType<typeof tree> | undefined;
      try {
        await whileHolding(
          (release) =>
            database.sql.begin(async (sql) => {
              await sql.unsafe("SELECT id FROM panda_force_document_spaces WHERE id=? FOR UPDATE", [alpha.space]);
              await release();
            }),
          async () => {
            held = tree(alpha.project);
            void held.catch(() => {});
            expect(await settlesBefore(held, 150)).toBe("waiting");
            expect(await settlesBefore(tree(beta.project), 8000)).toMatchObject({
              status: 200,
              value: { version: 1, nodes: [{ document: { title: "legacy" } }] },
            });
            expect(await settlesBefore(trash(gamma.project), 8000)).toEqual({
              status: 200,
              value: { documents: [], nextCursor: null },
            });
            const converted = await database.sql.unsafe(
              "SELECT spaceId,version FROM panda_force_document_tree_versions WHERE spaceId IN (?,?)",
              [beta.space, gamma.space],
            );
            expect(converted).toHaveLength(2);
          },
        );
      } finally {
        if (held) expect(await held).toMatchObject({ status: 200, value: { version: 1 } });
      }

      const files = await sqliteFiles(join(app.dir, "panda-state"));
      expect(files.map((path) => relative(join(app!.dir, "panda-state"), path))).toEqual([]);
      await app.stop();
      await app.start();
      expect((await call("/api/projects")).value.projects).toContainEqual(
        expect.objectContaining({ id: stored[0].id, code: "runtime-native" }),
      );
    } finally {
      await app?.dispose();
      await database.close();
    }
  },
  600000,
);
