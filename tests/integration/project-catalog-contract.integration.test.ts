import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseRegistry } from "../../src/server/database/registry.js";
import { MySQLSchemaConnection } from "../../src/server/database/mysql-schema.js";
import { mysqlProjectsModule } from "../../src/server/database/modules/projects.js";
import { ProjectCatalog } from "../../src/server/projects/catalog.js";
import type { ProjectRepository } from "../../src/server/projects/catalog-port.js";
import { MySQLProjectCatalog } from "../../src/server/projects/mysql-catalog.js";
import { isolatedMySQLDatabase, settlesBefore, whileHolding } from "../support/mysql-database.js";
import { createTemporaryDirectory } from "../support/temporary-directory.js";

type Catalog = ProjectRepository & Pick<ProjectCatalog | MySQLProjectCatalog, "sessionMembership" | "forgetSession">;
const fields = { code: "first", name: "First project" };
const invalidProject = { status: 400, messageId: "projects.errorInvalidProjectDetails" };
const invalidSelection = { status: 400, messageId: "projects.errorInvalidSessionSelection" };
const invalidSelectionSize = { status: 400, messageId: "projects.errorSelectBetween1And100Sessions" };

async function catalogContract(catalog: Catalog) {
  const first = await catalog.save(fields, 0);
  const project = first.projects[0]!;
  await expect((async () => catalog.save({ ...fields, id: "missing" }, first.revision))()).rejects.toMatchObject({
    status: 404,
    messageId: "projects.errorProjectNotFound",
  });
  for (const id of ["", null, false, 0, "project/other", "x".repeat(129)]) {
    await expect(
      (async () => catalog.save({ ...fields, id, code: "invalid" }, first.revision))(),
    ).rejects.toMatchObject(invalidProject);
  }
  for (const sessions of [[], Array.from({ length: 101 }, (_, index) => ({ id: `session-${index}` }))]) {
    await expect((async () => catalog.assign(project.id, sessions, first.revision))()).rejects.toMatchObject(
      invalidSelectionSize,
    );
  }
  for (const sessions of [[{ id: "" }], [{ id: "valid" }, { id: "valid" }]]) {
    await expect((async () => catalog.assign(project.id, sessions, first.revision))()).rejects.toMatchObject(
      invalidSelection,
    );
  }
  expect(await catalog.snapshot()).toEqual(first);
  const renamed = await catalog.save({ ...fields, id: project.id, name: "Renamed" }, first.revision);
  expect(renamed.projects[0]).toMatchObject({ id: project.id, name: "Renamed", createdAt: project.createdAt });

  const session = { id: "fixture-session", name: "Original", cwd: "/original", updatedAt: 12.9 };
  const checkpoint = { throughSeq: 8, throughBytes: 120 };
  const checkpointWithExtraMetadata = { ...checkpoint, id: "foreign-session" };
  const assigned = await catalog.assign(
    project.id,
    [{ ...session, checkpoint: checkpointWithExtraMetadata }],
    renamed.revision,
  );
  expect(await catalog.sessionMembership(session.id)).toEqual({ projectId: project.id, checkpoint });
  expect(await catalog.sessionMembership("foreign-session")).toBeNull();
  await expect(
    (async () => catalog.assign(null, [{ id: "unassigned" }, session], assigned.revision))(),
  ).rejects.toMatchObject({ status: 409, messageId: "projects.sessionProjectLocked" });
  expect(await catalog.snapshot()).toEqual(assigned);
  expect(
    await catalog.bindSession(project.id, { ...session, checkpoint: { throughSeq: 9, throughBytes: 140 } }),
  ).toEqual(assigned);
  expect(await catalog.refreshSessions([{ id: "unknown", name: "Unassigned" }])).toBeNull();
  const refreshed = await catalog.refreshSessions([
    { id: session.id, name: "An updated name" },
    ...Array.from({ length: 128 }, (_, index) => ({ id: `unknown-${index}`, name: "Unassigned" })),
    { id: session.id, cwd: "/updated" },
  ]);
  expect(refreshed?.assignments).toEqual([
    { id: session.id, name: "An updated name", cwd: "/updated", projectId: project.id, updatedAt: 12 },
  ]);
  expect(refreshed?.revision).toBe(assigned.revision + 1);
  expect(await catalog.refreshSessions([{ id: session.id, cwd: "/updated" }])).toBeNull();
  expect(
    await catalog.refreshSessions([
      { id: session.id, name: "Temporary" },
      { id: session.id, name: "An updated name" },
    ]),
  ).toBeNull();
  expect(await catalog.sessionMembership(session.id)).toEqual({ projectId: project.id, checkpoint });
  await expect(
    (async () => catalog.forgetSession(session.id, { projectId: "another-project", revision: assigned.revision }))(),
  ).rejects.toMatchObject({ status: 404, messageId: "projects.errorProjectNotFound" });
  await expect(
    (async () => catalog.forgetSession(session.id, { projectId: project.id, revision: assigned.revision }))(),
  ).rejects.toMatchObject({ status: 409 });
  expect(await catalog.snapshot()).toEqual(refreshed);
  expect(
    (await catalog.forgetSession(session.id, { projectId: project.id, revision: assigned.revision + 1 }))?.assignments,
  ).toEqual([]);
  expect(await catalog.sessionMembership(session.id)).toBeNull();
}

test("SQLite project catalog implements the shared project and session contract", async () => {
  const catalog = new ProjectCatalog(":memory:");
  try {
    await catalogContract(catalog);
  } finally {
    catalog.close();
  }
});

test("SQLite refresh reads session labels after the competing writer commits", async () => {
  const directory = createTemporaryDirectory("panda-project-refresh-", { preferMemory: true });
  const file = join(directory, "catalog.sqlite");
  const owner = new ProjectCatalog(file);
  const first = owner.save(fields, 0);
  const project = first.projects[0]!;
  const session = { id: "fixture-session", name: "Original", cwd: "/original", updatedAt: 12 };
  const assigned = owner.assign(project.id, [session], first.revision);
  const ready = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  const catalogModule = new URL("../../src/server/projects/catalog.ts", import.meta.url).href;
  const code = `
    import { ProjectCatalog } from ${JSON.stringify(catalogModule)};
    const catalog = new ProjectCatalog(${JSON.stringify(file)});
    const transaction = catalog.db.transaction.bind(catalog.db);
    catalog.db.transaction = (work) => {
      const operation = transaction(work);
      return Object.assign((...args) => operation(...args), {
        immediate(...args) {
          process.send("waiting");
          return operation.immediate(...args);
        },
      });
    };
    process.once("message", () => {
      try {
        catalog.refreshSessions([{ id: ${JSON.stringify(session.id)}, cwd: "/updated" }]);
      } finally {
        catalog.close();
        process.disconnect();
      }
    });
    process.send("ready");
  `;
  const peer = Bun.spawn([process.execPath, "-e", code], {
    stdout: "ignore",
    stderr: "pipe",
    ipc(message) {
      if (message === "ready") ready.resolve();
      if (message === "waiting") waiting.resolve();
    },
  });
  const unexpectedExit = peer.exited.then(async () => {
    throw new Error(await new Response(peer.stderr).text());
  });
  try {
    await Promise.race([ready.promise, unexpectedExit]);
    owner.db.exec("BEGIN IMMEDIATE");
    owner.assign(project.id, [{ ...session, name: "Concurrent name" }], assigned.revision);
    peer.send("refresh");
    await Promise.race([waiting.promise, unexpectedExit]);
    owner.db.exec("COMMIT");
    expect(await peer.exited).toBe(0);
    expect(owner.snapshot()).toMatchObject({
      revision: assigned.revision + 2,
      assignments: [{ ...session, projectId: project.id, name: "Concurrent name", cwd: "/updated" }],
    });
  } finally {
    if (owner.db.inTransaction) owner.db.exec("ROLLBACK");
    if (peer.exitCode === null) peer.kill();
    await peer.exited;
    owner.close();
    rmSync(directory, { recursive: true, force: true });
  }
}, 12000);

test.skipIf(!process.env.PANDA_FORCE_TEST_MYSQL_CONFIG_FILE)(
  "MySQL project catalog implements the shared project and session contract",
  async () => {
    const database = await isolatedMySQLDatabase("catalog");
    try {
      await new DatabaseRegistry().register(mysqlProjectsModule).upgrade(new MySQLSchemaConnection(database.sql));
      const catalog = new MySQLProjectCatalog(database.sql);
      await catalogContract(catalog);
      const peer = new MySQLProjectCatalog(database.sql);
      const snapshot = await catalog.snapshot();
      const projectId = snapshot.projects[0]!.id;
      const session = { id: "race-session", name: "Original", cwd: "/original", updatedAt: 12 };
      const assigned = await catalog.assign(projectId, [session], snapshot.revision);
      let refresh: ReturnType<typeof peer.refreshSessions> | undefined;
      try {
        await whileHolding(
          (hold) =>
            catalog.atomic(async () => {
              await catalog.assign(projectId, [{ ...session, name: "Concurrent name" }], assigned.revision);
              await hold();
            }),
          async () => {
            refresh = peer.refreshSessions([{ id: session.id, cwd: "/updated" }]);
            expect(await settlesBefore(refresh, 60)).toBe("waiting");
          },
        );
        expect(await refresh).toMatchObject({
          revision: assigned.revision + 2,
          assignments: [{ ...session, projectId, name: "Concurrent name", cwd: "/updated" }],
        });
      } finally {
        await refresh?.catch(() => undefined);
      }
    } finally {
      await database.close();
    }
  },
  30000,
);
