import type { SQL } from "bun";
import { SourceStageError } from "../../../shared/packages/stages/contracts.js";
import type { StorageValue } from "../../../shared/storage/session.js";
import { MySQLLedger, type AsyncStore } from "../mysql-ledger.js";
import { SourceStageLedger } from "./ledger.js";
import type { SourceStageConnection, SourceStageSqlValue } from "./ledger-records.js";
import type { SourceStageStore } from "./ports.js";
import type { SourceStageCapacity } from "./records.js";

const prefixes = {
  package: "panda_force_package",
  native_theme: "panda_force_native_theme",
  native_slides: "panda_force_native_slides",
} as const;

class MySQLStageConnection extends MySQLLedger implements SourceStageConnection<"async"> {
  constructor(pool: SQL, prefix: (typeof prefixes)[keyof typeof prefixes]) {
    super(pool, prefix + "_stages_guard", [
      "revision",
      "reservedBytes",
      "expiresAt",
      "createdAt",
      "updatedAt",
      "at",
      "ownBytes",
      "allBytes",
      "ownItems",
      "allItems",
      "count",
    ]);
  }

  readonly read = {
    transaction: <T>(work: () => StorageValue<T>) => this.readSnapshot(async () => work()),
  };
  readonly write = {
    transaction: <T>(work: () => StorageValue<T>) => this.transaction(async () => work()),
  };

  get<T>(sql: string, ...args: SourceStageSqlValue[]) {
    return this.query<T, SourceStageSqlValue[]>(sql).get(...args);
  }
  all<T>(sql: string, ...args: SourceStageSqlValue[]) {
    return this.query<T, SourceStageSqlValue[]>(sql).all(...args);
  }
  run(sql: string, ...args: SourceStageSqlValue[]) {
    return this.query(sql).run(...args);
  }
}

/** MySQL retains one owner and one native guard per configured staging namespace. */
export class MySQLSourceStages extends SourceStageLedger<"async"> implements AsyncStore<SourceStageStore> {
  private readonly connection: MySQLStageConnection;

  constructor(pool: SQL, capacity?: SourceStageCapacity, namespace: keyof typeof prefixes = "package") {
    if (!Object.hasOwn(prefixes, namespace)) throw new SourceStageError("stageInvalidInput");
    const prefix = prefixes[namespace];
    const connection = new MySQLStageConnection(pool, prefix);
    super("async", connection, prefix, capacity);
    this.connection = connection;
  }

  get transactionOwner() {
    return this.connection.transactionOwner;
  }

  lockConnection(sql: SQL) {
    return this.connection.lockConnection(sql);
  }

  withinConnection<T>(sql: SQL, work: () => Promise<T>) {
    return this.connection.withinConnection(sql, work);
  }
}
