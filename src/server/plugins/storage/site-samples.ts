import type { Database } from "bun:sqlite";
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

const statements = siteSampleStatements("sqlite");

/** Only execution receipts live here; project documents, source originals and attachments are never copied into SQL. */
export class SqliteSiteSamples implements SiteSampleStore {
  private readonly writes: SiteSampleWrites<"sync">;

  constructor(
    private db: Database,
    private now = Date.now,
  ) {
    this.writes = new SiteSampleWrites(
      "sync",
      { transaction: (work) => db.transaction(() => work()).immediate() },
      statements,
      {
        existing: (request, actor) => this.existing(request, actor),
        active: () => this.active(),
        total: () => db.query<{ total: number }, []>(statements.total).get()!.total,
        get: (id) => this.get(id),
        run: (sql, ...values) => db.query(sql).run(...values),
      },
      () => this.now(),
    );
  }
  existing(request: SiteSampleRequest, actor: string): SiteSampleBuild | null {
    const row = this.db.query<StoredSiteSample, [string]>(statements.existing).get(request.id);
    return replaySiteSample(row, request, actor);
  }
  create(request: SiteSampleRequest, capture: SiteSampleCapture, actor: string) {
    return this.writes.create(request, capture, actor);
  }
  owner(id: string) {
    const row = this.db.query<{ owner: string }, [string]>(statements.owner).get(id);
    if (!row) throw new PluginRegistryError("sampleNotFound");
    return row.owner;
  }
  get(id: string): SiteSampleBuild {
    const row = this.db.query<{ record: string }, [string]>(statements.get).get(id);
    if (!row) throw new PluginRegistryError("sampleNotFound");
    return JSON.parse(row.record);
  }
  input(id: string) {
    const row = this.db.query<StoredSiteSampleInput, [string]>(statements.input).get(id);
    return readSiteSampleInput(row);
  }
  update(id: string, changes: BuildRunChanges): SiteSampleBuild {
    return this.writes.update(id, changes);
  }
  private records(query: string, values: string[] = []): SiteSampleBuild[] {
    return this.db
      .query<{ record: string }, string[]>(query)
      .all(...values)
      .map((row) => JSON.parse(row.record));
  }
  active() {
    return this.records(statements.active);
  }
  artifacts() {
    return this.records(statements.artifacts).filter((job) => job.artifactAvailable);
  }
  list(actor: string) {
    return this.records(statements.list, [actor]);
  }
  latest(key: string, actor?: string) {
    if (actor !== undefined) return this.records(statements.latestOwned, [key, actor])[0] || null;
    return this.records(statements.latest, [key])[0] || null;
  }
  logs(id: string) {
    this.get(id);
    return this.db.query<{ logs: string }, [string]>(statements.logs).get(id)!.logs;
  }
  saveLogs(id: string, text: string) {
    this.db.query(statements.saveLogs).run(utf8Prefix(text, siteSampleLogLimit), id);
  }
  remove(id: string) {
    return this.writes.remove(id);
  }
}
