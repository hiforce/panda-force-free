import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import { openCreationDatabase } from "../../../creation/storage/database.js";
import {
  consolidateCreationSnapshots,
  creationSQLiteMappings,
  importCreationSQLite,
} from "../../../creation/storage/mysql-import.js";
import { migrationTargets } from "./contributor.js";
import type { ApplicationMigrationUnit } from "./coordinator.js";
import { missingSource, type FrozenMigrationCapture, type LegacySQLiteSource } from "./frozen-capture.js";
import type { LegacySourceBinding } from "./source-paths.js";

function initializeCreation(path: string) {
  openCreationDatabase(path).close();
}
export function applicationCreationSource(stateRoot: string, bind: LegacySourceBinding): LegacySQLiteSource {
  return {
    id: "creation-application",
    ...bind("creation", join(stateRoot, "creation", "tasks.sqlite")),
    initialize: initializeCreation,
  };
}
export const creationMigrationUnit: ApplicationMigrationUnit = {
  id: "creation",
  module: "creation",
  source: "creation",
  targetTables: migrationTargets(creationSQLiteMappings),
  copy: importCreationSQLite,
};

async function optionalEntry(path: string, kind: "directory" | "file") {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !(kind === "directory" ? info.isDirectory() : info.isFile()))
      throw Error("invalidMigrationSnapshot");
    return true;
  } catch (error) {
    if (!missingSource(error)) throw error;
    return false;
  }
}
async function capturePersonalCreation(root: string, capture: FrozenMigrationCapture) {
  const snapshots: { namespace: string; snapshotPath: string }[] = [];
  try {
    if (!(await optionalEntry(root, "directory"))) return snapshots;
    for (const entry of (await readdir(root, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!/^[a-f0-9]{64}$/.test(entry.name)) continue;
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw Error("invalidMigrationSnapshot");
      const folder = join(root, entry.name, "creation"),
        path = join(folder, "tasks.sqlite");
      if (!(await optionalEntry(folder, "directory")) || !(await optionalEntry(path, "file"))) continue;
      const source = await capture.capture({
        id: "creation-p-" + entry.name.slice(0, 48),
        path,
        initialize: initializeCreation,
        explicit: true,
      });
      snapshots.push({ namespace: "personal:" + entry.name, snapshotPath: source.snapshotPath });
    }
  } catch (error) {
    if (!missingSource(error)) throw error;
  }
  return snapshots;
}
export async function prepareCreationMigration(stateRoot: string, capture: FrozenMigrationCapture) {
  const application = capture.requireSource("creation-application");
  const snapshots = [
    { namespace: "application", snapshotPath: application.snapshotPath },
    ...(await capturePersonalCreation(join(stateRoot, "personal"), capture)),
  ];
  const frame = consolidateCreationSnapshots(join(capture.directory, "creation.sqlite"), snapshots);
  await capture.derived("creation", frame.snapshotPath);
}
