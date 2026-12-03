import type { SQL } from "bun";
import { MySQLLedger, type AsyncStore } from "../../packages/mysql-ledger.js";
import { RESOURCE_FRAME_MAX } from "../../../shared/builds/resource-frame.js";
import type { NativeSampleBuild } from "../../../shared/builds/native-samples.js";
import { terminalBuildRun, type BuildRunChanges } from "../../../shared/builds/run.js";
import { utf8Prefix } from "../../../shared/utf8.js";
import type { NativeSampleStore } from "./ports.js";
import { mysqlSampleQueries as queries } from "./sample-queries.js";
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
export class MySQLNativeSamples extends MySQLLedger implements AsyncStore<NativeSampleStore> {
  constructor(
    pool: SQL,
    private now = Date.now,
  ) {
    super(pool, "panda_force_native_samples_guard", [
      "inputReady",
      "terminal",
      "reservedBytes",
      "removed",
      "total",
      "visible",
      "active",
      "used",
      "owned",
    ]);
  }
  private async row(id: string): Promise<Row> {
    const row = await this.query<Row, [string]>(queries.row).get(id);
    return requireStoredSample(row);
  }
  async existing(actor: string, id: string, signature: string) {
    return this.readSnapshot(async () => {
      const row = await this.query<Row, [string]>(queries.row).get(id);
      return replayNativeSample(row, actor, signature);
    });
  }
  async reserve(actor: string, signature: string, job: NativeSampleBuild) {
    return this.transaction(async () => {
      const previous = await this.existing(actor, job.id, signature);
      if (previous) return { value: previous, created: false };
      const totals = (await this.query<NativeSampleCapacity, [string]>(queries.capacity).get(actor))!;
      requireNativeSampleCapacity(totals);
      await this.query(queries.reserve).run(job.id, actor, signature, job.key, JSON.stringify(job), RESOURCE_FRAME_MAX);
      return { value: reservation(await this.row(job.id)), created: true };
    });
  }
  async accept(id: string, inputHash: string, bytes: number) {
    return this.transaction(async () => {
      const accepted = acceptNativeSample(await this.row(id), inputHash, bytes, () => this.now());
      if (!accepted.write) return accepted.job;
      const next = accepted.job;
      await this.query(queries.accept).run(bytes, JSON.stringify(next), Number(terminalBuildRun(next)), id);
      return next;
    });
  }
  async owner(id: string) {
    return this.readSnapshot(async () => {
      return sampleOwner(await this.row(id));
    });
  }
  async get(id: string) {
    return this.readSnapshot(async () => {
      return record(await this.row(id));
    });
  }
  async reservation(id: string) {
    return this.readSnapshot(async () => {
      return reservation(await this.row(id));
    });
  }
  async active() {
    return this.readSnapshot(async () => {
      return (await this.query<Row, string[]>(queries.active).all()).map(record);
    });
  }
  async artifacts() {
    return this.readSnapshot(async () => {
      return sampleArtifacts(await this.query<Row, string[]>(queries.artifacts).all());
    });
  }
  async pending() {
    return this.readSnapshot(async () => {
      return (await this.query<Row, string[]>(queries.pending).all()).map(reservation);
    });
  }
  async cleanup() {
    return this.readSnapshot(async () => {
      return (await this.query<Row, string[]>(queries.cleanup).all()).map(record);
    });
  }
  async released(id: string) {
    return this.transaction(async () => {
      await this.query(queries.released).run(id);
    });
  }
  async latest(actor: string, key: string) {
    return this.readSnapshot(async () => {
      const row = (await this.query<Row, string[]>(queries.latest).all(actor, key))[0];
      return row ? record(row) : null;
    });
  }
  async list(actor: string) {
    return this.readSnapshot(async () => {
      return (await this.query<Row, string[]>(queries.list).all(actor)).map(record);
    });
  }
  async update(id: string, changes: BuildRunChanges) {
    return this.transaction(async () => {
      const next = updateBuildRunRecord(await this.get(id), changes, () => this.now());
      await this.query(queries.update).run(JSON.stringify(next), Number(terminalBuildRun(next)), id);
      return next;
    });
  }
  async logs(id: string) {
    return this.readSnapshot(async () => {
      await this.get(id);
      return (await this.query<
        {
          logs: string;
        },
        [string]
      >(queries.logs).get(id))!.logs;
    });
  }
  async saveLogs(id: string, value: string) {
    return this.transaction(async () => {
      await this.query(queries.saveLogs).run(utf8Prefix(value, 128 * 1024), id);
    });
  }
  async archive(id: string) {
    return this.transaction(async () => {
      requireTerminalSample(await this.get(id));
      await this.update(id, { artifactAvailable: false });
      await this.query(queries.archive).run(id);
    });
  }
}
