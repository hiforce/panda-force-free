import type { BuildSourceRevision, SiteBuild, SiteBuildRequest } from "../../shared/builds/jobs.js";
import { RESOURCE_FRAME_MAX } from "../../shared/builds/resource-frame.js";
import type { ResourceBuildRequest } from "../../shared/builds/resources.js";
import { terminalBuildRun, type BuildRunChanges } from "../../shared/builds/run.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../shared/storage/session.js";
import { SiteBuildError } from "./errors.js";
import type { ResourceInputReservation } from "./resource-input-port.js";

export interface ProjectResourceRecords {
  existing(request: SiteBuildRequest, actor?: string): SiteBuild | null;
  stored(id: string): SiteBuild;
  insert(
    request: SiteBuildRequest,
    input: ResourceBuildRequest,
    sources: BuildSourceRevision[],
    snapshot?: SiteBuild["sourceSnapshot"],
  ): SiteBuild;
  update(id: string, changes: BuildRunChanges): SiteBuild;
}
type NativeRecords = {
  [K in keyof ProjectResourceRecords]: (
    ...params: Parameters<ProjectResourceRecords[K]>
  ) => StorageValue<ReturnType<ProjectResourceRecords[K]>>;
};

interface Row {
  owner: string;
  ready: number;
  reservedBytes: number;
}
interface PendingRow {
  record: string;
  ready: number;
  reservedBytes: number;
}
type Totals = { used: number; owned: number };
type Values = (string | number)[];
interface ResourceRows {
  get<T>(statement: string, ...values: Values): StorageValue<T | null>;
  all<T>(statement: string): StorageValue<T[]>;
  run(statement: string, ...values: Values): StorageValue<unknown>;
}

export interface ProjectResourceWorkflowPorts<M extends StorageMode> {
  mode: M;
  dialect: "sqlite" | "mysql";
  records: NativeRecords;
  rows: ResourceRows;
  transactions: { read: StorageTransaction<M>; write: StorageTransaction<M>; update: StorageTransaction<M> };
}

function resourceStatements(dialect: "sqlite" | "mysql") {
  const mysql = dialect === "mysql";
  const prefix = mysql ? "panda_force_" : "";
  const resources = prefix + "site_build_resource_inputs";
  const builds = prefix + "site_builds";
  const order = mysql ? "b.sequence" : "b.rowid";
  return {
    row: `SELECT * FROM ${resources} WHERE id=?`,
    totals: `SELECT COALESCE(sum(reservedBytes),0) AS used,COALESCE(sum(CASE WHEN owner=? THEN reservedBytes ELSE 0 END),0) AS owned FROM ${resources}`,
    reserve: `INSERT INTO ${resources}(id,owner,reservedBytes) VALUES(?,?,?)`,
    accept: `UPDATE ${resources} SET ready=1,reservedBytes=? WHERE id=?`,
    pending: `SELECT b.record,r.ready,r.reservedBytes FROM ${resources} r JOIN ${builds} b ON b.id=r.id WHERE r.ready=0 AND b.terminal=0 ORDER BY ${order} LIMIT 16`,
    cleanup: `SELECT b.record FROM ${resources} r JOIN ${builds} b ON b.id=r.id WHERE r.reservedBytes>0 AND b.terminal=1 ORDER BY ${order} LIMIT 16`,
    released: `UPDATE ${resources} SET reservedBytes=0 WHERE id=?`,
  };
}

function assertTheme(request: SiteBuildRequest, input: ResourceBuildRequest) {
  if (
    !request.nativeTheme ||
    input.engine !== request.engine ||
    input.descriptor.theme.id !== request.nativeTheme.id ||
    input.descriptor.theme.version !== request.nativeTheme.version
  )
    throw new SiteBuildError("invalidInput");
}

/** Resource receipts retain the caller's native build transaction and serialize only metadata. */
export class ProjectResourceWorkflow<M extends StorageMode> {
  private readonly reads: StorageSession<M>;
  private readonly writes: StorageSession<M>;
  private readonly updates: StorageSession<M>;
  private readonly sql: ReturnType<typeof resourceStatements>;

  private readonly mode: M;
  private readonly records: NativeRecords;
  private readonly rows: ResourceRows;

  constructor({ mode, dialect, records, rows, transactions }: ProjectResourceWorkflowPorts<M>) {
    this.mode = mode;
    this.records = records;
    this.rows = rows;
    this.sql = resourceStatements(dialect);
    this.reads = new StorageSession(mode, transactions.read, "site build resource read");
    this.writes = new StorageSession(mode, transactions.write, "site build resource write");
    this.updates = new StorageSession(mode, transactions.update, "site build resource update");
  }

  private row(id: string): StorageValue<Row> {
    return this.reads.step(this.rows.get<Row>(this.sql.row, id), (row) => {
      if (!row) throw new SiteBuildError("notFound", 404);
      return row;
    });
  }

  authorize(actor: string | undefined, id: string) {
    return this.reads.transaction<void>(() => {
      if (!actor) throw new SiteBuildError("notFound", 404);
      return this.reads.step(this.row(id), (row) => {
        if (row.owner !== actor) throw new SiteBuildError("notFound", 404);
      });
    });
  }

  identity(id: string) {
    return this.reads.transaction<{ actor: string; theme: { id: string; version: string; digest: string } }>(() =>
      this.reads.step(this.records.stored(id), (job) => {
        if (!job.nativeTheme) throw new SiteBuildError("snapshotUnavailable", 503);
        const { id: themeId, version, digest } = job.nativeTheme;
        return this.reads.step(this.row(id), (row) => ({ actor: row.owner, theme: { id: themeId, version, digest } }));
      }),
    );
  }

  reserve(
    actor: string,
    request: SiteBuildRequest,
    input: ResourceBuildRequest,
    sources: BuildSourceRevision[],
    snapshot?: SiteBuild["sourceSnapshot"],
  ) {
    if (this.mode === "sync") assertTheme(request, input);
    return this.writes.transaction<{ value: ResourceInputReservation<SiteBuild>; created: boolean }>(() => {
      if (this.mode === "async") assertTheme(request, input);
      return this.writes.step(this.records.existing(request, actor), (previous) => {
        if (previous) return this.writes.step(this.reservation(previous.id), (value) => ({ value, created: false }));
        return this.writes.step(this.rows.get<Totals>(this.sql.totals, actor), (totals) => {
          if (totals!.used + RESOURCE_FRAME_MAX > 2 * 1024 ** 3 || totals!.owned + RESOURCE_FRAME_MAX > 512 * 1024 ** 2)
            throw new SiteBuildError("storageFull", 429);
          return this.writes.step(this.records.insert(request, input, sources, snapshot), (job) =>
            this.writes.step(this.rows.run(this.sql.reserve, job.id, actor, RESOURCE_FRAME_MAX), () =>
              this.writes.step(this.reservation(job.id), (value) => ({ value, created: true })),
            ),
          );
        });
      });
    });
  }

  reservation(id: string) {
    return this.reads.transaction<ResourceInputReservation<SiteBuild>>(() =>
      this.reads.step(this.row(id), (row) =>
        this.reads.step(this.records.stored(id), (job) => ({
          job,
          ready: !!row.ready,
          reservedBytes: row.reservedBytes,
        })),
      ),
    );
  }

  get(id: string) {
    return this.reads.transaction<SiteBuild>(() => this.records.stored(id));
  }

  update(id: string, changes: BuildRunChanges) {
    return this.updates.transaction<SiteBuild>(() => this.records.update(id, changes));
  }

  accept(id: string, inputHash: string, bytes: number) {
    return this.writes.transaction<SiteBuild>(() =>
      this.writes.step(this.records.stored(id), (job) =>
        this.writes.step(this.row(id), () => {
          if (job.inputHash !== inputHash || !Number.isSafeInteger(bytes) || bytes < 16 || bytes > RESOURCE_FRAME_MAX)
            throw new SiteBuildError("snapshotUnavailable", 503);
          if (terminalBuildRun(job)) return job;
          const accepted = job.phase === "cancelling" ? this.records.update(id, { phase: "cancelled" }) : job;
          return this.writes.step(accepted, (next) =>
            this.writes.step(this.rows.run(this.sql.accept, bytes, id), () => next),
          );
        }),
      ),
    );
  }

  pending() {
    return this.reads.transaction<ResourceInputReservation<SiteBuild>[]>(() =>
      this.reads.step(this.rows.all<PendingRow>(this.sql.pending), (rows) =>
        rows.map((row) => ({
          job: JSON.parse(row.record) as SiteBuild,
          ready: !!row.ready,
          reservedBytes: row.reservedBytes,
        })),
      ),
    );
  }

  cleanup() {
    return this.reads.transaction<SiteBuild[]>(() =>
      this.reads.step(this.rows.all<{ record: string }>(this.sql.cleanup), (rows) =>
        rows.map((row) => JSON.parse(row.record) as SiteBuild),
      ),
    );
  }

  released(id: string) {
    return this.updates.transaction<void>(() =>
      this.updates.step(this.get(id), (job) => {
        if (!terminalBuildRun(job)) throw new SiteBuildError("buildActive", 409);
        return this.updates.step(this.rows.run(this.sql.released, id), () => undefined);
      }),
    );
  }
}
