import { createHash } from "node:crypto";
import type { BuildInput } from "../../../shared/builds/contracts.js";
import { terminalBuildRun, type BuildRunChanges } from "../../../shared/builds/run.js";
import { buildThemeMetadata } from "../../../shared/builds/theme.js";
import type { SiteSampleBuild, SiteSampleRequest } from "../../../shared/plugins/site-samples.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import { PluginRegistryError } from "../errors.js";
import type { SiteSampleCapture } from "../ports.js";

export interface StoredSiteSample {
  owner: string;
  request: string;
  record: string;
}

export interface StoredSiteSampleInput {
  input: string | null;
  record: string;
}

const hashInput = (input: BuildInput) => createHash("sha256").update(JSON.stringify(input)).digest("hex");
const mutable = new Set(["phase", "connection", "error", "image", "outputBytes", "fileCount", "artifactAvailable"]);
export const siteSampleLogLimit = 128 * 1024;
const siteSampleCapacity = 1000;

export function replaySiteSample(row: StoredSiteSample | null, request: SiteSampleRequest, actor: string) {
  if (!row) return null;
  if (row.owner !== actor) throw new PluginRegistryError("sampleNotFound");
  if (row.request !== JSON.stringify(request)) throw new PluginRegistryError("sampleConflict");
  return JSON.parse(row.record) as SiteSampleBuild;
}

function checkSiteSampleCapacity(active: number) {
  if (active >= 4) throw new PluginRegistryError("sampleBusy");
}

function newSiteSampleRecord(id: string, { input, key, context }: SiteSampleCapture, now: number): SiteSampleBuild {
  return {
    id,
    key,
    context,
    theme: buildThemeMetadata(input.theme),
    site: input.site,
    engine: input.engine,
    inputHash: hashInput(input),
    phase: "queued",
    createdAt: now,
    updatedAt: now,
    error: null,
    connection: "ready",
    outputBytes: 0,
    fileCount: 0,
    artifactAvailable: false,
    image: null,
  };
}

export function readSiteSampleInput(row: StoredSiteSampleInput | null): BuildInput {
  if (row?.input) {
    try {
      const input: BuildInput = JSON.parse(row.input);
      const record: SiteSampleBuild = JSON.parse(row.record);
      if (hashInput(input) === record.inputHash) return input;
    } catch {
      // Invalid stored execution data uses the same fault as a missing or mismatched snapshot.
    }
  }
  throw new PluginRegistryError("sampleArtifactUnavailable");
}

function updateSiteSampleRecord(current: SiteSampleBuild, changes: BuildRunChanges, now: () => number) {
  if (terminalBuildRun(current)) {
    if (changes.phase !== undefined || changes.artifactAvailable !== false || !current.artifactAvailable)
      return current;
    return { ...current, artifactAvailable: false, updatedAt: now() };
  }
  const safe = Object.fromEntries(
    Object.entries(changes).filter(([key, value]) => value !== undefined && mutable.has(key)),
  );
  return { ...current, ...safe, updatedAt: now() };
}

/** Both databases persist the same receipt. Ordering columns and initial log storage are backend-specific. */
export function siteSampleStatements(dialect: "sqlite" | "mysql") {
  const mysql = dialect === "mysql";
  const table = mysql ? "panda_force_site_sample_runs" : "site_sample_runs";
  const sequence = mysql ? "sequence" : "rowid";
  return {
    existing: `SELECT owner,request,record FROM ${table} WHERE id=?`,
    total: `SELECT count(*) AS total FROM ${table}`,
    owner: `SELECT owner FROM ${table} WHERE id=?`,
    get: `SELECT record FROM ${table} WHERE id=?`,
    input: `SELECT input,record FROM ${table} WHERE id=?`,
    update: `UPDATE ${table} SET record=?,terminal=?,input=CASE WHEN ?=1 THEN NULL ELSE input END WHERE id=?`,
    active: `SELECT record FROM ${table} WHERE terminal=0 ORDER BY ${sequence}`,
    artifacts: `SELECT record FROM ${table} WHERE terminal=1 ORDER BY ${sequence} DESC`,
    list: `SELECT record FROM ${table} WHERE owner=? ORDER BY ${sequence} DESC LIMIT 100`,
    latestOwned: `SELECT record FROM ${table} WHERE sampleKey=? AND owner=? ORDER BY ${sequence} DESC LIMIT 1`,
    latest: `SELECT record FROM ${table} WHERE sampleKey=? ORDER BY ${sequence} DESC LIMIT 1`,
    logs: `SELECT logs FROM ${table} WHERE id=?`,
    saveLogs: `UPDATE ${table} SET logs=? WHERE id=?`,
    remove: `DELETE FROM ${table} WHERE id=?`,
    insert: mysql
      ? "INSERT INTO panda_force_site_sample_runs(id,owner,sampleKey,request,record,input,createdAt,logs) VALUES(?,?,?,?,?,?,?,'')"
      : "INSERT INTO site_sample_runs(id,owner,sampleKey,request,record,input,createdAt) VALUES(?,?,?,?,?,?,?)",
  };
}

function siteSampleInsert(request: SiteSampleRequest, capture: SiteSampleCapture, actor: string, now: number) {
  const record = newSiteSampleRecord(request.id, capture, now);
  const values = [
    record.id,
    actor,
    capture.key,
    JSON.stringify(request),
    JSON.stringify(record),
    JSON.stringify(capture.input),
    record.createdAt,
  ] as const;
  return { record, values };
}

function siteSampleUpdate(current: SiteSampleBuild, changes: BuildRunChanges, now: () => number) {
  const next = updateSiteSampleRecord(current, changes, now);
  if (next === current) return null;
  const terminal = Number(terminalBuildRun(next));
  return { record: next, values: [JSON.stringify(next), terminal, terminal] as const };
}

interface SiteSampleWriteRows {
  existing(request: SiteSampleRequest, actor: string): StorageValue<SiteSampleBuild | null>;
  active(): StorageValue<SiteSampleBuild[]>;
  total(): StorageValue<number>;
  get(id: string): StorageValue<SiteSampleBuild>;
  run(sql: string, ...values: (string | number)[]): StorageValue<unknown>;
}

/** Admission and settlement run inside the write transaction supplied by the backend. */
export class SiteSampleWrites<M extends StorageMode> {
  private readonly session: StorageSession<M>;

  constructor(
    mode: M,
    transactions: StorageTransaction<M>,
    private readonly statements: ReturnType<typeof siteSampleStatements>,
    private readonly rows: SiteSampleWriteRows,
    private readonly now: () => number,
  ) {
    this.session = new StorageSession(mode, transactions, "site sample write");
  }

  create(request: SiteSampleRequest, capture: SiteSampleCapture, actor: string) {
    return this.session.transaction(() =>
      this.session.step(this.rows.existing(request, actor), (previous) => {
        if (previous) return previous;
        return this.session.step(this.rows.active(), (active) => {
          checkSiteSampleCapacity(active.length);
          return this.session.step(this.rows.total(), (total) => {
            if (total >= siteSampleCapacity) throw new PluginRegistryError("libraryStorageFull");
            const { record, values } = siteSampleInsert(request, capture, actor, this.now());
            return this.session.step(this.rows.run(this.statements.insert, ...values), () => structuredClone(record));
          });
        });
      }),
    );
  }

  update(id: string, changes: BuildRunChanges) {
    return this.session.transaction(() =>
      this.session.step(this.rows.get(id), (current) => {
        const write = siteSampleUpdate(current, changes, this.now);
        return write
          ? this.session.step(this.rows.run(this.statements.update, ...write.values, id), () => write.record)
          : current;
      }),
    );
  }

  remove(id: string) {
    return this.session.transaction(() =>
      this.session.step(this.rows.get(id), (current) => {
        if (!terminalBuildRun(current)) throw new PluginRegistryError("sampleConflict");
        return this.session.step(this.rows.run(this.statements.remove, id), () => undefined);
      }),
    );
  }
}
