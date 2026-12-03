import {
  StorageEvaluation,
  type StorageMode,
  type StorageResult,
  type StorageTransaction,
  type StorageValue,
} from "../../../shared/storage/session.js";
import {
  SourceStageError,
  type SourceStageEvent,
  type SourceStagePurpose,
} from "../../../shared/packages/stages/contracts.js";
import type { SourceStageCandidate, SourceStageCreation } from "./ports.js";
import { stageView, type SourceStageRow } from "./records.js";

export type SourceStageSqlValue = string | number | null;
export interface SourceStageConnection<M extends StorageMode> {
  read: StorageTransaction<M>;
  write: StorageTransaction<M>;
  get<T>(statement: string, ...args: SourceStageSqlValue[]): StorageResult<M, T | null>;
  all<T>(statement: string, ...args: SourceStageSqlValue[]): StorageResult<M, T[]>;
  run(statement: string, ...args: SourceStageSqlValue[]): StorageResult<M, unknown>;
}

export type SourceStageTablePrefix =
  "package" | "panda_force_package" | "panda_force_native_theme" | "panda_force_native_slides";

export interface SourceStageUsage {
  ownBytes: number;
  allBytes: number;
  ownItems: number;
  allItems: number;
}

function sourceStageStatements(mode: StorageMode, prefix: SourceStageTablePrefix) {
  const stages = prefix + "_source_stages";
  const events = prefix + "_source_stage_events";
  const kind =
    mode === "sync" ? "json_extract(request,'$.source.kind')" : "JSON_UNQUOTE(JSON_EXTRACT(request,'$.source.kind'))";
  return {
    row: `SELECT * FROM ${stages} WHERE actor=? AND id=?`,
    operation: `SELECT * FROM ${stages} WHERE actor=? AND operationId=?`,
    candidates: `SELECT actor,id,purpose,revision,state FROM ${stages}
      WHERE (state='reserved' AND ${kind}='github') OR state IN('uploaded','removing')
      OR (state IN('uploading','acquiring','writing') AND expiresAt<=?) ORDER BY createdAt,id LIMIT 16`,
    list: `SELECT * FROM ${stages} WHERE actor=? AND purpose=? AND state!='removed' ORDER BY updatedAt DESC,id LIMIT 50`,
    events: `SELECT revision,state,at,digest,failure FROM ${events} WHERE id=? ORDER BY revision`,
    emit: `INSERT INTO ${events} VALUES(?,?,?,?,?,?)`,
    update: `UPDATE ${stages} SET revision=?,state=?,reservedBytes=?,digest=?,origin=?,failure=?,token=?,expiresAt=?,updatedAt=? WHERE id=?`,
    usage: `SELECT COALESCE(SUM(CASE WHEN actor=? THEN reservedBytes ELSE 0 END),0) AS ownBytes,COALESCE(SUM(reservedBytes),0) AS allBytes,COALESCE(SUM(actor=?),0) AS ownItems,COUNT(*) AS allItems FROM ${stages} WHERE state!='removed'`,
    count: `SELECT COUNT(*) AS count FROM ${stages}`,
    insert: `INSERT INTO ${stages} (id,actor,operationId,purpose,request,limits,fingerprint,revision,state,reservedBytes,digest,origin,failure,token,expiresAt,createdAt,updatedAt,entryPolicy) VALUES(?,?,?,?,?,?,?,1,'reserved',?,NULL,NULL,NULL,NULL,NULL,?,?,'logical-links/v2')`,
  };
}

/** Keeps statement contracts, row encoding and event order shared across the native connections. */
export class SourceStageRecords<M extends StorageMode> {
  private readonly sql: ReturnType<typeof sourceStageStatements>;
  private readonly values: StorageEvaluation<M>;

  constructor(
    mode: M,
    private readonly db: SourceStageConnection<M>,
    prefix: SourceStageTablePrefix,
  ) {
    this.sql = sourceStageStatements(mode, prefix);
    this.values = new StorageEvaluation(mode, "source stage record");
  }

  require(actor: string, id: string): StorageValue<SourceStageRow> {
    return this.values.step(this.db.get<SourceStageRow>(this.sql.row, actor, id), (row) => {
      if (!row) throw new SourceStageError("stageNotFound");
      return row;
    });
  }

  operation(actor: string, operationId: string) {
    return this.db.get<SourceStageRow>(this.sql.operation, actor, operationId);
  }

  candidates(now: number) {
    return this.db.all<SourceStageCandidate>(this.sql.candidates, now);
  }

  list(actor: string, purpose: SourceStagePurpose) {
    return this.db.all<SourceStageRow>(this.sql.list, actor, purpose);
  }

  events(id: string) {
    return this.db.all<SourceStageEvent>(this.sql.events, id);
  }

  usage(actor: string) {
    return this.db.get<SourceStageUsage>(this.sql.usage, actor, actor);
  }

  count() {
    return this.values.step(this.db.get<{ count: number }>(this.sql.count), (row) => row!.count);
  }

  insert(stage: SourceStageCreation) {
    return this.db.run(
      this.sql.insert,
      stage.id,
      stage.actor,
      stage.operationId,
      stage.purpose,
      JSON.stringify(stage.request),
      JSON.stringify(stage.limits),
      stage.fingerprint,
      stage.reservedBytes,
      stage.now,
      stage.now,
    );
  }

  emit(row: SourceStageRow) {
    return this.db.run(this.sql.emit, row.id, row.revision, row.state, row.updatedAt, row.digest, row.failure);
  }

  save(row: SourceStageRow) {
    row.revision++;
    const changed = this.db.run(
      this.sql.update,
      row.revision,
      row.state,
      row.reservedBytes,
      row.digest,
      row.origin,
      row.failure,
      row.token,
      row.expiresAt,
      row.updatedAt,
      row.id,
    );
    return this.values.step(changed, () => this.values.step(this.emit(row), () => stageView(row)));
  }
}
