import { Database } from "bun:sqlite";
import { chmod, lstat, mkdir, open } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { readPrivateDatabaseFile } from "../../../database/config.js";
import {
  captureFrozenSQLiteSource,
  prepareFrozenSQLiteSource,
  snapshotDigest,
  verifyFrozenSQLiteSource,
  type FrozenSQLiteSource,
} from "../../../database/migration/snapshot.js";

export interface LegacySourceFile {
  path: string;
  explicit: boolean;
}
type Initializer = (path: string) => void | Promise<void>;
export interface LegacySQLiteSource extends LegacySourceFile {
  id: string;
  initialize: Initializer;
}

export function missingSource(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === "ENOENT";
}
async function assertSourceFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw Error("invalidMigrationSnapshot");
}
export async function assertExplicitSource({ path, explicit }: LegacySourceFile): Promise<void> {
  if (!explicit) return;
  try {
    await assertSourceFile(path);
  } catch (error) {
    if (missingSource(error)) throw Error("migrationSourceMissing", { cause: error });
    throw error;
  }
}
function emptySQLite(path: string) {
  new Database(path, { create: true, strict: true }).close();
}
async function syncFile(path: string, write?: Buffer) {
  const file = write === undefined ? await open(path, "r") : await open(path, "wx", 0o400);
  try {
    if (write !== undefined) await file.writeFile(write);
    await file.sync();
  } finally {
    await file.close();
  }
}

/** Each operation owns the ordered recovery artifacts and their immutable IDs. */
export async function createFrozenMigrationCapture(directory: string) {
  if (!isAbsolute(directory)) throw Error("invalidMigrationSnapshot");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const root = await lstat(directory);
  if (!root.isDirectory() || root.isSymbolicLink()) throw Error("invalidMigrationSnapshot");
  const sources = new Map<string, FrozenSQLiteSource>();
  const record = (source: FrozenSQLiteSource) => {
    if (sources.has(source.id)) throw Error("migrationSourceChanged");
    sources.set(source.id, source);
    return source;
  };
  const requireSource = (id: string) => {
    const source = sources.get(id);
    if (!source) throw Error("migrationSourceMissing");
    return source;
  };
  const alias = (sourceId: string, id: string) => record({ ...requireSource(sourceId), id });
  const raw = async (id: string, sourcePath: string, initializeEmpty: Initializer = emptySQLite) =>
    record(await captureFrozenSQLiteSource({ id, directory, sourcePath, initializeEmpty }));
  const normalize = async (id: string, source: FrozenSQLiteSource, initialize: Initializer) =>
    record({ ...(await prepareFrozenSQLiteSource(source, join(directory, id + ".sqlite"), initialize)), id });
  async function capture({ id, path, initialize, explicit }: LegacySQLiteSource) {
    if (explicit) await assertSourceFile(path);
    return normalize(id, await raw(id + "-raw", path), initialize);
  }
  async function derived(id: string, path: string, originalPath: string | null = null) {
    await chmod(path, 0o400);
    await syncFile(path);
    return record({ id, originalPath, snapshotPath: path, ...(await snapshotDigest(path)) });
  }
  async function json(id: string, source: LegacySourceFile, maxBytes: number, privateMode = true) {
    let bytes: Buffer;
    try {
      bytes = await readPrivateDatabaseFile(source.path, maxBytes, privateMode);
    } catch (error) {
      if (missingSource(error) && !source.explicit) return undefined;
      throw error;
    }
    const snapshotPath = join(directory, id + ".json");
    await syncFile(snapshotPath, bytes);
    return derived(id, snapshotPath, source.path);
  }
  async function verify() {
    for (const source of sources.values()) await verifyFrozenSQLiteSource(source);
    return [...sources.values()];
  }
  return { directory, alias, requireSource, raw, normalize, capture, derived, json, verify };
}
export type FrozenMigrationCapture = Awaited<ReturnType<typeof createFrozenMigrationCapture>>;
