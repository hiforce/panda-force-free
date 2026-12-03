import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createStoredAdministrator } from "../../src/server/auth/administrator-store.js";
import { createStoredPassword } from "../../src/server/auth/security.js";
import {
  createLegacySQLiteMigrationSources,
  type LegacySQLiteMigrationSourceOptions,
} from "../../src/server/application/database/migration/legacy-sources.js";
import type { ApplicationMigrationManifest } from "../../src/server/application/database/migration/coordinator.js";

async function withFixture(run: (options: LegacySQLiteMigrationSourceOptions) => Promise<void>) {
  const stateRoot = await mkdtemp(join(tmpdir(), "pf-legacy-source-"));
  try {
    await run({
      stateRoot,
      operationId: "00000000-0000-4000-8000-000000000001",
      current: { schema: 1, driver: "sqlite" },
      target: {
        schema: 1,
        driver: "mysql",
        mysql: {
          hostname: "127.0.0.1",
          port: 3306,
          database: "migration_fixture",
          username: "fixture",
          password: "fixture-password",
          tls: { mode: "verify" },
          max: 2,
          connectionTimeout: 5,
          idleTimeout: 30,
        },
      },
      env: { CODEX_HOME: join(stateRoot, "model"), HOME: join(stateRoot, "home") },
    });
  } finally {
    await rm(stateRoot, { recursive: true, force: true });
  }
}
async function createSQLite(path: string, initialize?: (db: Database) => void) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const db = new Database(path, { strict: true });
  try {
    initialize?.(db);
  } finally {
    db.close();
  }
}
function snapshot(manifest: ApplicationMigrationManifest, id: string) {
  const result = manifest.sources.find((source) => source.id === id);
  if (!result) throw Error(`Missing snapshot ${id}`);
  return result;
}

// Capture and copy order are independent of the order-insensitive unit fingerprint.
const regularSources = [
  "projects",
  "documents",
  "skills",
  "skill-workspace",
  "harness",
  "gadgets",
  "cli-auth",
  "plugins",
  "portable-templates",
  "native-themes",
  "native-slides",
  "package-sources",
  "native-theme-sources",
  "native-slides-sources",
  "native-samples",
  "template-previews",
  "creation-application",
  "knowledge",
  "search",
  "embeddings",
  "bots",
];
const copyUnits = [
  "identity",
  "projects",
  "content-access",
  "documents",
  "document-ownership",
  "editorial",
  "skills",
  "skill-workspace",
  "gadgets",
  "harness",
  "plugins",
  "portable-templates",
  "native-themes",
  "native-slides",
  "template-previews",
  "package-sources",
  "native-theme-sources",
  "native-slides-sources",
  "site-builds",
  "native-samples",
  "creation",
  "publishing",
  "connections",
  "delivery",
  "knowledge",
  "search",
  "search-embeddings",
  "cli-auth",
  "settings",
  "bots",
];

test(
  "shared and independent publication sources preserve the v1 capture and copy contracts",
  () =>
    withFixture(async (options) => {
      const { stateRoot } = options;
      const implicitDocuments = join(stateRoot, "data", "documents.sqlite");
      const shared = await createLegacySQLiteMigrationSources({
        ...options,
        paths: { publication: implicitDocuments },
      });
      const manifest = await shared.prepare(join(stateRoot, "frozen-shared"));
      expect(manifest.sources.map(({ id }) => id)).toEqual([
        ...regularSources.flatMap((id) => [id + "-raw", id]),
        "publication-raw",
        "delivery-chunks",
        "creation",
        "identity-revocations-raw",
        "identity-revocations",
        "identity-users-raw",
        "identity-users",
        "identity",
        "settings",
      ]);
      const raw = snapshot(manifest, "documents-raw");
      expect(raw.originalPath).toBeNull();
      expect(snapshot(manifest, "publication-raw")).toEqual({ ...raw, id: "publication-raw" });
      expect(shared.units.map(({ id }) => id)).toEqual(copyUnits);
      const sharedFrames = shared.units.filter(({ id }) =>
        ["site-builds", "publishing", "connections", "delivery"].includes(id),
      );
      expect(sharedFrames.map(({ source }) => source)).toEqual(["documents", "documents", "documents", "documents"]);

      const publication = join(stateRoot, "legacy", "publication.sqlite");
      await createSQLite(publication);
      const independent = await createLegacySQLiteMigrationSources({ ...options, paths: { publication } });
      const split = await independent.prepare(join(stateRoot, "frozen-split"));
      expect(split.sources.slice(2, 6).map(({ id }) => id)).toEqual([
        "documents-raw",
        "documents",
        "publication-raw",
        "publication",
      ]);
      expect(snapshot(split, "publication-raw").originalPath).toBe(publication);
      expect(snapshot(split, "publication-raw").snapshotPath).not.toBe(snapshot(split, "documents-raw").snapshotPath);
      expect(independent.units.map(({ id }) => id)).toEqual(copyUnits);
      const splitFrames = independent.units.filter(({ id }) =>
        ["site-builds", "publishing", "connections", "delivery"].includes(id),
      );
      expect(splitFrames.map(({ source }) => source)).toEqual(["documents", "documents", "publication", "publication"]);
    }),
  30000,
);

test(
  "configured SQLite sources and revocations fail before creating frozen data",
  () =>
    withFixture(async (options) => {
      const { stateRoot } = options;
      const target = join(stateRoot, "sqlite.sqlite"),
        link = join(stateRoot, "symlink.sqlite");
      await createSQLite(target);
      await symlink(target, link);
      const directory = join(stateRoot, "frozen");
      const missing = join(stateRoot, "missing.sqlite");
      for (const [paths, error] of [
        [{ projects: missing }, "migrationSourceMissing"],
        [{ publication: missing }, "migrationSourceMissing"],
        [{ revocations: missing }, "migrationSourceMissing"],
        [{ documents: link }, "invalidMigrationSnapshot"],
        [{ legacyRevocations: link }, "invalidMigrationSnapshot"],
      ] as const) {
        const plan = await createLegacySQLiteMigrationSources({ ...options, paths });
        await expect(plan.prepare(directory)).rejects.toThrow(error);
        await expect(lstat(directory)).rejects.toHaveProperty("code", "ENOENT");
      }
      await expect(
        createLegacySQLiteMigrationSources({ ...options, paths: { projects: "relative.sqlite" } }),
      ).rejects.toThrow("invalidMigrationConfiguration");
      const identity = await createLegacySQLiteMigrationSources({
        ...options,
        paths: { administrator: "relative.json" },
      });
      await expect(identity.prepare(directory)).rejects.toThrow("invalidMigrationConfiguration");
      expect((await lstat(directory)).isDirectory()).toBe(true);
    }),
  30000,
);

test(
  "identity and visibility files remain private and personal namespaces retain all owner digits",
  () =>
    withFixture(async (options) => {
      const root = options.stateRoot;
      const administrator = join(root, "administrator.json"),
        password = join(root, "password.json");
      const visibility = join(root, "visibility.json"),
        revocations = join(root, "revocations.sqlite"),
        legacy = join(root, "legacy.sqlite");
      const adminRecord = JSON.stringify(createStoredAdministrator("migration-owner", "fixture-password-123"));
      await writeFile(administrator, adminRecord, { mode: 0o600 });
      await writeFile(password, JSON.stringify(createStoredPassword("fixture-password-123")), { mode: 0o600 });
      await writeFile(visibility, JSON.stringify({ revision: 3, hiddenProjects: {} }), { mode: 0o644 });
      const sharedDigest = "c".repeat(64),
        expiredDigest = "d".repeat(64);
      for (const [path, expiry] of [
        [revocations, 5],
        [legacy, 10],
      ] as const) {
        await createSQLite(path, (db) => {
          db.exec("CREATE TABLE revoked_sessions(digest TEXT PRIMARY KEY,expires_at INTEGER NOT NULL)");
          db.query("INSERT INTO revoked_sessions VALUES(?,?)").run(sharedDigest, expiry);
          if (path === legacy) db.query("INSERT INTO revoked_sessions VALUES(?,?)").run(expiredDigest, -1);
        });
      }
      const owners = ["b".repeat(64), "a".repeat(64)];
      for (const owner of owners) await createSQLite(join(root, "personal", owner, "creation", "tasks.sqlite"));
      const plan = await createLegacySQLiteMigrationSources({
        ...options,
        projectVisibilityPath: visibility,
        paths: { administrator, password, revocations, legacyRevocations: legacy },
      });
      const manifest = await plan.prepare(join(root, "frozen"));
      const personal = manifest.sources.filter(({ id }) => id.startsWith("creation-p-"));
      expect(personal.map(({ id }) => id)).toEqual(
        owners.toReversed().flatMap((owner) => {
          const id = "creation-p-" + owner.slice(0, 48);
          return [id + "-raw", id];
        }),
      );
      const creation = new Database(snapshot(manifest, "creation").snapshotPath, { readonly: true });
      try {
        expect(creation.query("SELECT namespace FROM creation_ledgers ORDER BY rowid").values()).toEqual([
          ["application"],
          ...owners.toReversed().map((owner) => ["personal:" + owner]),
        ]);
      } finally {
        creation.close();
      }
      const identity = new Database(snapshot(manifest, "identity").snapshotPath, { readonly: true });
      try {
        expect(identity.query("SELECT digest,expires_at FROM revoked_sessions ORDER BY digest").values()).toEqual([
          [sharedDigest, 10],
          [expiredDigest, -1],
        ]);
        expect(identity.query("SELECT id FROM identity_credentials ORDER BY id").values()).toEqual([
          ["administrator"],
          ["managed-password"],
        ]);
      } finally {
        identity.close();
      }
      for (const id of ["identity-administrator-raw", "identity-password-raw", "settings-visibility-raw"]) {
        expect((await lstat(snapshot(manifest, id).snapshotPath)).mode & 0o777).toBe(0o400);
      }
      expect(await readFile(administrator, "utf8")).toBe(adminRecord);
      expect((await lstat(administrator)).mode & 0o777).toBe(0o600);
      expect((await lstat(visibility)).mode & 0o777).toBe(0o644);
    }),
  30000,
);

test(
  "unsafe credential files fail instead of generating an empty identity frame",
  () =>
    withFixture(async (options) => {
      const root = options.stateRoot;
      const broad = join(root, "broad.json"),
        large = join(root, "too-large.json");
      const link = join(root, "linked.json"),
        password = join(root, "password.json");
      await writeFile(broad, "{}", { mode: 0o640 });
      await writeFile(large, Buffer.alloc(65537), { mode: 0o600 });
      await writeFile(password, "{}", { mode: 0o600 });
      await symlink(password, link);
      for (const [name, path] of [
        ["wide-mode", broad],
        ["large", large],
      ] as const) {
        const plan = await createLegacySQLiteMigrationSources({ ...options, paths: { password: path } });
        const directory = join(root, name);
        await expect(plan.prepare(directory)).rejects.toThrow("invalidDatabaseConfiguration");
        await expect(lstat(join(directory, "identity-password-raw.json"))).rejects.toHaveProperty("code", "ENOENT");
      }
      const symlinked = await createLegacySQLiteMigrationSources({ ...options, paths: { password: link } });
      await expect(symlinked.prepare(join(root, "link"))).rejects.toHaveProperty("code", "ELOOP");
      const missing = await createLegacySQLiteMigrationSources({
        ...options,
        paths: { password: join(root, "absent.json") },
      });
      await expect(missing.prepare(join(root, "missing"))).rejects.toHaveProperty("code", "ENOENT");
    }),
  30000,
);

test(
  "changing Bot storage invalidates a compiled plan before any snapshot is written",
  () =>
    withFixture(async (options) => {
      const plan = await createLegacySQLiteMigrationSources(options);
      const directory = join(options.stateRoot, "frozen"),
        config = join(options.stateRoot, "config", "bot-database.json");
      await mkdir(dirname(config), { mode: 0o700 });
      await writeFile(config, JSON.stringify(options.target), { mode: 0o600 });
      await expect(plan.prepare(directory)).rejects.toThrow("botDatabaseTargetMismatch");
      await expect(lstat(directory)).rejects.toHaveProperty("code", "ENOENT");
      const preserved = await createLegacySQLiteMigrationSources(options);
      const mismatchedTLS = { ...options.target, mysql: { ...options.target.mysql, tls: { mode: "disabled" } } };
      await writeFile(config, JSON.stringify(mismatchedTLS), { mode: 0o600 });
      await expect(createLegacySQLiteMigrationSources(options)).rejects.toThrow("botDatabaseTargetMismatch");
      await expect(preserved.prepare(directory)).rejects.toThrow("botDatabaseTargetMismatch");
      await expect(lstat(directory)).rejects.toHaveProperty("code", "ENOENT");
      await writeFile(config, JSON.stringify(options.target), { mode: 0o600 });
      const manifest = await preserved.prepare(directory);
      expect(manifest.preservedModules).toEqual(["bots"]);
      expect(manifest.sources.some(({ id }) => id === "bots-raw")).toBe(false);
      expect(preserved.units.some(({ module }) => module === "bots")).toBe(false);
    }),
  30000,
);
