import { Database } from "bun:sqlite";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { localAuthPaths } from "../../../auth/paths.js";
import { importRevocations } from "../../../auth/revocation-migration.js";
import { captureIdentitySnapshot, migrateIdentitySnapshot } from "../../../auth/mysql-migration.js";
import { SQLiteLocalUsers } from "../../../auth/users/sqlite.js";
import { identityMySQLModels } from "../../../database/modules/identity.js";
import { settingsMySQLModels } from "../../../database/modules/settings.js";
import { existingApplicationPath } from "../../../environment.js";
import { captureVisibilitySnapshot, migrateSettingsSnapshot } from "../../../misc/visibility-migration.js";
import type { ApplicationMigrationUnit } from "./coordinator.js";
import { assertExplicitSource, type FrozenMigrationCapture } from "./frozen-capture.js";
import type { LegacySourceBinding } from "./source-paths.js";

export const identityMigrationUnit: ApplicationMigrationUnit = {
  id: "identity",
  module: "identity",
  source: "identity",
  targetTables: identityMySQLModels.map(({ name }) => name),
  copy: migrateIdentitySnapshot,
};
export const settingsMigrationUnit: ApplicationMigrationUnit = {
  id: "settings",
  module: "settings",
  source: "settings",
  targetTables: settingsMySQLModels.map(({ name }) => name),
  copy: migrateSettingsSnapshot,
};
function initializeRevocations(path: string) {
  const db = new Database(path, { create: true, strict: true });
  try {
    db.exec("CREATE TABLE IF NOT EXISTS revoked_sessions(digest TEXT PRIMARY KEY,expires_at INTEGER NOT NULL)");
  } finally {
    db.close();
  }
}

export function identityMigration(
  stateRoot: string,
  auth: ReturnType<typeof localAuthPaths>,
  bind: LegacySourceBinding,
) {
  async function preflightRevocations() {
    for (const name of ["revocations", "legacyRevocations"] as const)
      await assertExplicitSource(bind(name, auth[name]));
  }
  async function prepare(capture: FrozenMigrationCapture) {
    const administrator = await capture.json(
        "identity-administrator-raw",
        bind("administrator", auth.administrator),
        65536,
      ),
      password = await capture.json("identity-password-raw", bind("password", auth.password), 65536);
    const revocationPath = bind("revocations", auth.revocations).path,
      legacyPath = bind("legacyRevocations", auth.legacyRevocations).path;
    const current = await capture.raw("identity-revocations-raw", revocationPath, initializeRevocations);
    const legacy =
      legacyPath === revocationPath
        ? undefined
        : await capture.raw("identity-legacy-revocations-raw", legacyPath, initializeRevocations);
    const merged = await capture.normalize("identity-revocations", current, (path) => {
      initializeRevocations(path);
      if (!legacy) return;
      const db = new Database(path, { strict: true });
      try {
        importRevocations(db, legacy.snapshotPath, Number.MIN_SAFE_INTEGER);
      } finally {
        db.close();
      }
    });
    const users = await capture.capture({
      id: "identity-users",
      path: join(stateRoot, "data", "users.sqlite"),
      explicit: false,
      initialize: (path) => new SQLiteLocalUsers(path).close(),
    });
    const identity = await captureIdentitySnapshot({
      directory: join(capture.directory, "identity-frame"),
      administratorPath: administrator?.snapshotPath,
      passwordPath: password?.snapshotPath,
      revocationsSnapshotPath: merged.snapshotPath,
      usersSnapshotPath: users.snapshotPath,
    });
    await capture.derived("identity", identity);
  }
  return { preflightRevocations, prepare };
}

export async function prepareSettingsMigration(
  capture: FrozenMigrationCapture,
  env: NodeJS.ProcessEnv,
  visibilityOverride?: string,
) {
  const path =
    visibilityOverride ??
    existingApplicationPath(
      join(env.CODEX_HOME ?? join(env.HOME ?? homedir(), ".codex"), "panda-force-project-visibility.json"),
    );
  if (!isAbsolute(path)) throw Error("invalidMigrationConfiguration");
  const visibility = await capture.json("settings-visibility-raw", { path, explicit: false }, 4 * 1024 * 1024, false);
  const settings = await captureVisibilitySnapshot({
    directory: join(capture.directory, "settings-frame"),
    path: visibility?.snapshotPath,
  });
  await capture.derived("settings", settings);
}
