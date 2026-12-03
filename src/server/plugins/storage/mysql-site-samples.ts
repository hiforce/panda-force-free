import type { SQL } from "bun";
import { MySQLLedger, type AsyncStore } from "../../packages/mysql-ledger.js";
import type { BuildInput } from "../../../shared/builds/contracts.js";
import type { BuildRunChanges } from "../../../shared/builds/run.js";
import type { SiteSampleBuild, SiteSampleRequest } from "../../../shared/plugins/site-samples.js";
import { utf8Prefix } from "../../../shared/utf8.js";
import { PluginRegistryError } from "../errors.js";
import type { SiteSampleCapture, SiteSampleStore } from "../ports.js";
import {
  readSiteSampleInput,
  replaySiteSample,
  siteSampleLogLimit,
  siteSampleStatements,
  SiteSampleWrites,
  type StoredSiteSample,
  type StoredSiteSampleInput,
} from "./site-sample-record.js";

const statements = siteSampleStatements("mysql");

/** Only execution receipts live here; project documents, source originals and attachments are never copied into SQL. */
export class MySQLSiteSamples extends MySQLLedger implements AsyncStore<SiteSampleStore> {
  private readonly writes: SiteSampleWrites<"async">;

  constructor(
    pool: SQL,
    private now = Date.now,
  ) {
    super(pool, "panda_force_plugins_guard", ["createdAt", "terminal", "active", "total", "owned", "visible"]);
    this.writes = new SiteSampleWrites(
      "async",
      { transaction: (work) => this.transaction(async () => work()) },
      statements,
      {
        existing: (request, actor) => this.existing(request, actor),
        active: () => this.active(),
        total: async () => (await this.query<{ total: number }, []>(statements.total).get())!.total,
        get: (id) => this.get(id),
        run: (sql, ...values) => this.query(sql).run(...values),
      },
      () => this.now(),
    );
  }
  async existing(request: SiteSampleRequest, actor: string): Promise<SiteSampleBuild | null> {
    return this.readSnapshot(async () => {
      const row = await this.query<StoredSiteSample, [string]>(statements.existing).get(request.id);
      return replaySiteSample(row, request, actor);
    });
  }
  async create(request: SiteSampleRequest, capture: SiteSampleCapture, actor: string) {
    return this.writes.create(request, capture, actor);
  }
  async owner(id: string) {
    return this.readSnapshot(async () => {
      const row = await this.query<
        {
          owner: string;
        },
        [string]
      >(statements.owner).get(id);
      if (!row) throw new PluginRegistryError("sampleNotFound");
      return row.owner;
    });
  }
  async get(id: string): Promise<SiteSampleBuild> {
    return this.readSnapshot(async () => {
      const row = await this.query<
        {
          record: string;
        },
        [string]
      >(statements.get).get(id);
      if (!row) throw new PluginRegistryError("sampleNotFound");
      return JSON.parse(row.record);
    });
  }
  async input(id: string): Promise<BuildInput> {
    return this.readSnapshot(async () => {
      const row = await this.query<StoredSiteSampleInput, [string]>(statements.input).get(id);
      return readSiteSampleInput(row);
    });
  }
  async update(id: string, changes: BuildRunChanges): Promise<SiteSampleBuild> {
    return this.writes.update(id, changes);
  }
  private async records(query: string, values: string[] = []): Promise<SiteSampleBuild[]> {
    return (
      await this.query<
        {
          record: string;
        },
        string[]
      >(query).all(...values)
    ).map((row) => JSON.parse(row.record));
  }
  async active() {
    return this.readSnapshot(async () => {
      return await this.records(statements.active);
    });
  }
  async artifacts() {
    return this.readSnapshot(async () => {
      return (await this.records(statements.artifacts)).filter((job) => job.artifactAvailable);
    });
  }
  async list(actor: string) {
    return this.readSnapshot(async () => {
      return await this.records(statements.list, [actor]);
    });
  }
  async latest(key: string, actor?: string) {
    return this.readSnapshot(async () => {
      if (actor !== undefined) return (await this.records(statements.latestOwned, [key, actor]))[0] || null;
      return (await this.records(statements.latest, [key]))[0] || null;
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
      >(statements.logs).get(id))!.logs;
    });
  }
  async saveLogs(id: string, text: string) {
    return this.transaction(async () => {
      await this.query(statements.saveLogs).run(utf8Prefix(text, siteSampleLogLimit), id);
    });
  }
  async remove(id: string) {
    return this.writes.remove(id);
  }
}
