import type { SQL } from "bun";
import { MySQLLedger, type MySQLLedgerTransaction } from "../packages/mysql-ledger.js";
import { FileVariantWorkflow, variantStatements, type FileVariantRow } from "./variant-workflows.js";

export class MySQLFileVariantRepository extends MySQLLedger {
  private readonly statements = variantStatements("mysql");
  private readonly files = new FileVariantWorkflow(
    "async",
    {
      insert: (values) => this.query(this.statements.insertReference).run(...values),
      row: (id) => this.query<FileVariantRow, [string]>(this.statements.fileReference).get(id),
    },
    {
      read: { transaction: (work) => this.readSnapshot(async () => work()) },
      write: { transaction: (work) => this.transaction(async () => work()) },
    },
  );

  readonly register = this.files.register.bind(this.files);
  readonly reference = this.files.reference.bind(this.files);

  constructor(pool: SQL, documentTransaction?: MySQLLedgerTransaction) {
    super(pool, "panda_force_publishing_guard", [], documentTransaction);
  }
}
