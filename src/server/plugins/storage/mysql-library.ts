import type { SQL } from "bun";
import { MySQLLedger, type AsyncStore } from "../../packages/mysql-ledger.js";
import type { TemplateLibraryStore } from "../ports.js";
import { TemplateLibraryWorkflow } from "./library-workflow.js";

export class MySQLTemplateLibrary extends MySQLLedger implements AsyncStore<TemplateLibraryStore> {
  readonly asynchronous = true;
  private readonly library = new TemplateLibraryWorkflow(
    "async",
    "mysql",
    {
      all: <R>(statement: string) => this.query<R, []>(statement).all(),
      get: <R>(statement: string, ...parameters: (string | number)[]) =>
        this.query<R, (string | number)[]>(statement).get(...parameters),
      run: (statement, ...parameters) => this.query(statement).run(...parameters),
    },
    {
      read: { transaction: (work) => this.readSnapshot(async () => work()) },
      write: { transaction: (work) => this.transaction(async () => work()) },
    },
  );

  readonly snapshot = this.library.snapshot.bind(this.library);
  readonly get = this.library.get.bind(this.library);
  readonly release = this.library.release.bind(this.library);
  readonly save = this.library.save.bind(this.library);
  readonly validate = this.library.validate.bind(this.library);
  readonly publish = this.library.publish.bind(this.library);
  readonly remove = this.library.remove.bind(this.library);

  constructor(pool: SQL) {
    super(pool, "panda_force_plugins_guard", [
      "revision",
      "publishedAt",
      "updatedAt",
      "fixtureCount",
      "bytes",
      "count",
    ]);
  }
}
