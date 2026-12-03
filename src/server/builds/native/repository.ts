import type { Database } from "bun:sqlite";
import { RESOURCE_FRAME_MAX } from "../../../shared/builds/resource-frame.js";
import type { NativeSampleBuild } from "../../../shared/builds/native-samples.js";
import { terminalBuildRun, type BuildRunChanges } from "../../../shared/builds/run.js";
import { utf8Prefix } from "../../../shared/utf8.js";
import type { NativeSampleStore } from "./ports.js";
import { sqliteSampleQueries as queries } from "./sample-queries.js";

import { updateBuildRunRecord } from "../build-record.js";
import {
  acceptNativeSample,
  replayNativeSample,
  requireNativeSampleCapacity,
  requireStoredSample,
  sampleArtifacts,
  sampleOwner,
  requireTerminalSample,
  sampleRecord as record,
  sampleReservation as reservation,
  type NativeSampleCapacity,
  type NativeSampleRow as Row,
} from "./sample-record.js";

/** Preparing inputs are never dispatched. Capacity remains reserved until durable file cleanup succeeds. */
export class SqliteNativeSamples implements NativeSampleStore {
  constructor(
    private db: Database,
    private now = Date.now,
  ) {}
  private row(id: string): Row {
    const row = this.db.query<Row, [string]>(queries.row).get(id);
    return requireStoredSample(row);
  }
  existing(actor: string, id: string, signature: string) {
    const row = this.db.query<Row, [string]>(queries.row).get(id);
    return replayNativeSample(row, actor, signature);
  }
  reserve(actor: string, signature: string, job: NativeSampleBuild) {
    return this.db
      .transaction(() => {
        const previous = this.existing(actor, job.id, signature);
        if (previous) return { value: previous, created: false };
        const totals = this.db.query<NativeSampleCapacity, [string]>(queries.capacity).get(actor)!;
        requireNativeSampleCapacity(totals);
        this.db.query(queries.reserve).run(job.id, actor, signature, job.key, JSON.stringify(job), RESOURCE_FRAME_MAX);
        return { value: reservation(this.row(job.id)), created: true };
      })
      .immediate();
  }
  accept(id: string, inputHash: string, bytes: number) {
    return this.db
      .transaction(() => {
        const accepted = acceptNativeSample(this.row(id), inputHash, bytes, () => this.now());
        if (!accepted.write) return accepted.job;
        const next = accepted.job;
        this.db.query(queries.accept).run(bytes, JSON.stringify(next), Number(terminalBuildRun(next)), id);
        return next;
      })
      .immediate();
  }
  owner(id: string) {
    return sampleOwner(this.row(id));
  }
  get(id: string) {
    return record(this.row(id));
  }
  reservation(id: string) {
    return reservation(this.row(id));
  }
  active() {
    return this.db.query<Row, string[]>(queries.active).all().map(record);
  }
  artifacts() {
    return sampleArtifacts(this.db.query<Row, string[]>(queries.artifacts).all());
  }
  pending() {
    return this.db.query<Row, string[]>(queries.pending).all().map(reservation);
  }
  cleanup() {
    return this.db.query<Row, string[]>(queries.cleanup).all().map(record);
  }
  released(id: string) {
    this.db.query(queries.released).run(id);
  }
  latest(actor: string, key: string) {
    const row = this.db.query<Row, string[]>(queries.latest).all(actor, key)[0];
    return row ? record(row) : null;
  }
  list(actor: string) {
    return this.db.query<Row, string[]>(queries.list).all(actor).map(record);
  }
  update(id: string, changes: BuildRunChanges) {
    return this.db
      .transaction(() => {
        const next = updateBuildRunRecord(this.get(id), changes, () => this.now());
        this.db.query(queries.update).run(JSON.stringify(next), Number(terminalBuildRun(next)), id);
        return next;
      })
      .immediate();
  }
  logs(id: string) {
    this.get(id);
    return this.db.query<{ logs: string }, [string]>(queries.logs).get(id)!.logs;
  }
  saveLogs(id: string, value: string) {
    this.db.query(queries.saveLogs).run(utf8Prefix(value, 128 * 1024), id);
  }
  archive(id: string) {
    this.db
      .transaction(() => {
        requireTerminalSample(this.get(id));
        this.update(id, { artifactAvailable: false });
        this.db.query(queries.archive).run(id);
      })
      .immediate();
  }
}
