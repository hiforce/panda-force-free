import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { access, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApplicationSQLiteConnections } from "../../src/server/application/publication-connections.js";
import { LocalTargets } from "../../src/server/connections/adapters/local-targets.js";
import { LocalSiteDelivery } from "../../src/server/delivery/adapters/local-site.js";
import { digest } from "../../src/server/delivery/digest.js";
import type { SitePublicationPlan } from "../../src/shared/delivery/contracts.js";

test("awaited target policy rejects a protected path before claim and rechecks before activation", async () => {
  const root = await mkdtemp(join(tmpdir(), "publication-async-targets-"));
  try {
    let protectedRoots: string[] = [],
      lookups = 0,
      release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const denied = new LocalTargets([{ id: "local", path: root }], async () => {
      await blocked;
      return [root];
    });
    const pending = denied.claim(join(root, "blocked"), randomUUID());
    expect(await readdir(root)).toEqual([]);
    release();
    await expect(pending).rejects.toThrow("protectedPath");
    expect(await readdir(root)).toEqual([]);
    const targets = new LocalTargets([{ id: "local", path: root }], async () => {
      lookups++;
      await Promise.resolve();
      return protectedRoots;
    });
    const id = randomUUID(),
      connectionId = randomUUID(),
      projectId = randomUUID(),
      destination = join(root, "site"),
      content = Buffer.from("frozen"),
      now = Date.now();
    const plan: SitePublicationPlan = {
      id,
      connectionId,
      connectionVersion: 1,
      buildId: randomUUID(),
      projectId,
      spaceId: randomUUID(),
      fingerprint: digest("plan"),
      createdAt: now,
      expiresAt: now + 86400000,
      fileCount: 1,
      outputBytes: content.length,
      servedPath: join(destination, "current"),
      connection: {
        id: connectionId,
        projectId,
        connector: "local-site",
        name: "Fixture",
        root: "local",
        directory: "site",
        publicUrl: "https://example.com/",
        version: 1,
        enabled: true,
        createdAt: now,
        updatedAt: now,
      },
      build: {
        id: randomUUID(),
        site: { title: "Fixture", url: "https://example.com", basePath: "/", locale: "en" },
        engine: "hexo",
        inputHash: digest("input"),
        sources: [],
        image: null,
      },
    };
    const artifact = {
      protocol: 1 as const,
      bytes: content.length,
      files: [{ path: "index.html", data: content.toString("base64"), sha256: digest(content) }],
    };
    await expect(
      new LocalSiteDelivery(targets).deliver(plan, artifact, {
        fence: 1,
        run(step, operation) {
          if (step === "activating") protectedRoots = [destination];
          return operation();
        },
        async remote() {
          throw Error("unexpected remote operation");
        },
      }),
    ).rejects.toThrow("protectedPath");
    expect(lookups).toBeGreaterThan(3);
    await expect(access(plan.servedPath)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("SQLite cannot defer local target ownership outside its transaction", async () => {
  const root = await mkdtemp(join(tmpdir(), "publication-sqlite-targets-"));
  const db = new Database(":memory:");
  try {
    let sourceRoots: () => string[] = () => [];
    const { targets } = createApplicationSQLiteConnections({
      db,
      env: {},
      stateRoot: root,
      requireProject: () => {},
      sourceRoots: () => sourceRoots(),
    });
    const destination = join(root, "published", "site");
    const id = randomUUID();
    sourceRoots = (async () => []) as unknown as () => string[];
    expect(() => targets.claim(destination, id)).toThrow("invalidRoots");
    await expect(access(destination)).rejects.toMatchObject({ code: "ENOENT" });

    sourceRoots = () => [];
    expect(targets.claim(destination, id)).toBeUndefined();
    sourceRoots = () => [destination];
    expect(() => targets.assertOwned(destination, id)).toThrow("protectedPath");
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});
