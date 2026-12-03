import { createFileContentServices } from "../../src/server/application/file-content.js";
import { expect, test } from "bun:test";
import { ProjectCatalog } from "../../src/server/projects/catalog.js";
import { createContentAccess } from "../../src/server/content-access/integration/feature.js";
import { createSQLiteContentAccessPersistence } from "../../src/server/content-access/storage/grants.js";
import { DocumentFileProjects } from "../../src/server/documents/files/projects.js";
import { scopedFileDocuments } from "../../src/server/content-access/integration/files.js";
import { projectFileApiFixture } from "../support/project-file-api-fixture.js";
import { projectKnowledgeMarkdown } from "../../src/server/project-content/paths.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ProjectContentCoordinator } from "../../src/server/project-content/coordinator.js";

test("SQLite creator reservations participate in the project catalog transaction", async () => {
  const catalog = new ProjectCatalog(":memory:");
  const root = await mkdtemp(join(tmpdir(), "panda-creator-reservation-"));
  const owner = "a".repeat(64);
  const member = "b".repeat(64);
  const project = "project-1";
  try {
    catalog.db.query("INSERT INTO projects VALUES('project-1','fixture','Fixture','',1,1)").run();
    const persistence = createSQLiteContentAccessPersistence(catalog.db);
    const requireProject = (id: string) => catalog.project(id);
    const options = {
      stateRoot: root,
      projects: () => catalog.snapshot().projects,
      requireProject,
      documents: new DocumentFileProjects(root, requireProject),
      owner: () => owner,
      localAdministrator: () => owner,
      ownerAllowed: () => true,
    };
    const report = (error: unknown) => {
      throw error;
    };
    const feature = createContentAccess({ ...options, report, openPersistence: () => persistence }, {});
    expect(() => feature.reserveCreator(owner, project, [member])).toThrow("invalidInput");
    const reserve = () => feature.reserveCreator(owner, project, [member]);
    expect(() =>
      catalog.db.transaction(() => {
        reserve();
        expect(persistence.store.projectOwner?.(project)).toBe(owner);
        throw new Error("Roll back the catalog reservation");
      })(),
    ).toThrow("Roll back the catalog reservation");
    expect(persistence.store.projectOwner?.(project)).toBeNull();
    expect(persistence.store.role(member, project)).toBeNull();
    const asynchronousAdapter = createContentAccess(
      {
        ...options,
        report,
        openPersistence: () => ({
          ...persistence,
          catalogReservation: {
            active: true,
            reserveCreator: (id, project, time, members) => {
              persistence.catalogReservation?.reserveCreator(id, project, time, members);
              return Promise.resolve() as unknown as undefined;
            },
          },
        }),
      },
      {},
    );
    expect(() => catalog.db.transaction(() => asynchronousAdapter.reserveCreator(owner, project, [member]))()).toThrow(
      "invalidInput",
    );
    expect(persistence.store.projectOwner?.(project)).toBeNull();
    catalog.db.transaction(reserve)();
    expect(persistence.store.projectOwner?.(project)).toBe(owner);
    expect(persistence.store.role(member, project)).toBe("contributor");
  } finally {
    catalog.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("persistence initialization failures are reported and cross-project access fails closed", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-unavailable-access-"));
  const owner = "a".repeat(64);
  const failure = new Error("Cannot open membership store");
  const reported: unknown[] = [];
  const requireProject = () => {
    throw new Error("Unavailable authorization must not read project data");
  };
  try {
    const feature = createContentAccess(
      {
        openPersistence: () => {
          throw failure;
        },
        stateRoot: root,
        projects: () => [],
        requireProject,
        documents: new DocumentFileProjects(root, requireProject),
        owner: () => owner,
        localAdministrator: () => owner,
        ownerAllowed: () => true,
        report: (error) => reported.push(error),
      },
      {},
    );
    expect(reported).toEqual([failure]);
    expect(() => feature.require(owner, "project-1")).toThrow("documents.unavailable");
    expect(() => feature.require(owner, "personal")).not.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("independent owner adapters queue reads of the same physical project instead of failing on ref-lock contention", async () => {
  const files = await projectFileApiFixture();
  try {
    const project = await files.application().projectContent.view("project-1", async (project) => project),
      outcomes = await Promise.allSettled(
        Array.from({ length: 8 }, () => new ProjectContentCoordinator(project.owned).read(["tree.json"])),
      );
    expect(outcomes.map((row) => row.status)).toEqual(Array(8).fill("fulfilled"));
  } finally {
    await files.close();
  }
}, 30000);

test("cached and previously opened file authorities cannot write after a project grant is revoked", async () => {
  const files = await projectFileApiFixture(),
    catalog = new ProjectCatalog(":memory:"),
    root = await mkdtemp(join(tmpdir(), "panda-scope-access-")),
    admin = "a".repeat(64),
    alice = "b".repeat(64);
  try {
    catalog.db.query("INSERT INTO projects VALUES('project-1','fixture-project','Fixture','',1,1)").run();
    const feature = createContentAccess(
        {
          openPersistence: () => createSQLiteContentAccessPersistence(catalog.db),
          stateRoot: root,
          projects: () => catalog.snapshot().projects,
          requireProject: (id) => catalog.project(id),
          documents: files.application().projectContent,
          owner: () => admin,
          localAdministrator: () => admin,
          ownerAllowed: () => true,
          report: () => {},
        },
        {},
      ),
      scoped = scopedFileDocuments(
        createFileContentServices,
        { root: files.root, assetRoot: files.assetRoot },
        feature.require,
      );
    await expect(feature.require(alice, "project-1")).rejects.toThrow();
    await feature.service.set(admin, { project: "project-1", owner: alice, role: "contributor", revision: 0 });
    const app = scoped(alice, "contribute"),
      repository = await app.projectContent.view("project-1", async (project) => project),
      before = await repository.coordinator.view(async (view) => view.commit);
    expect((await feature.service.view(alice)).projects.map((p) => p.id)).toEqual(["project-1"]);
    await feature.service.set(admin, { project: "project-1", owner: alice, role: "reader", revision: 1 });
    await expect(app.originals.metadata("project-1")).rejects.toMatchObject({ status: 404 });
    await expect(app.creations.list("project-1")).rejects.toMatchObject({ status: 404 });
    expect(scoped(alice, "contribute")).toBe(app);
    await expect(app.projectContent.view("project-1", async () => null)).rejects.toMatchObject({
      code: "notFound",
      status: 404,
    });
    let planned = false;
    await expect(
      repository.coordinator.plan(
        {
          operationId: randomUUID(),
          intent: "stale-permission",
          author: { name: "Fixture", email: "scope@example.test" },
          message: "Reject stale scope",
        },
        async () => {
          planned = true;
          return {
            changes: [
              { path: projectKnowledgeMarkdown("k-access-guard"), content: Buffer.from("Must never be saved") },
            ],
          };
        },
      ),
    ).rejects.toMatchObject({ code: "notFound", status: 404 });
    expect(planned).toBe(false);
    expect(await files.application().projectContent.view("project-1", async (_project, view) => view.commit)).toBe(
      before,
    );
    await expect(scoped(alice, "read").navigation.tree("project-1")).resolves.toHaveProperty("nodes");
    await feature.service.set(admin, { project: "project-1", owner: alice, role: null, revision: 2 });
    await expect(scoped(alice, "read").navigation.tree("project-1")).rejects.toMatchObject({
      code: "notFound",
      status: 404,
    });
    await expect(feature.service.grants(alice, "project-1")).rejects.toThrow("forbidden");
  } finally {
    catalog.close();
    await files.close();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

test("an asynchronous authorization check prevents publishing a plan after its permission is revoked", async () => {
  const files = await projectFileApiFixture();
  try {
    const project = await files.application().projectContent.view("project-1", async (p) => p),
      before = await project.coordinator.view(async (view) => view.commit);
    let allowed = true,
      planned = false;
    const scoped = new ProjectContentCoordinator(project.owned, async () => {
      await Promise.resolve();
      if (!allowed) throw Error("Permission revoked");
    });
    await expect(
      scoped.plan(
        {
          operationId: randomUUID(),
          intent: "revocation-during-planning",
          author: { name: "Author", email: "author@example.test" },
          message: "Must not publish",
        },
        async () => {
          planned = true;
          allowed = false;
          return {
            changes: [{ path: projectKnowledgeMarkdown("k-revoked"), content: Buffer.from("Private material") }],
          };
        },
      ),
    ).rejects.toThrow("Permission revoked");
    expect(planned).toBe(true);
    expect(await project.coordinator.view(async (view) => view.commit)).toBe(before);
    await expect(scoped.read(["tree.json"])).rejects.toThrow("Permission revoked");
  } finally {
    await files.close();
  }
}, 30000);
