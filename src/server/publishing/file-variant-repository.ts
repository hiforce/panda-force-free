import type { Database } from "bun:sqlite";
import type { StorageTransaction } from "../../shared/storage/session.js";
import { FileVariantWorkflow, variantStatements, type FileVariantRow } from "./variant-workflows.js";

export class FileVariantRepository extends FileVariantWorkflow<"sync"> {
  constructor(db: Database) {
    const statements = variantStatements("sqlite");
    const direct: StorageTransaction<"sync"> = { transaction: (work) => work() };
    super(
      "sync",
      {
        insert: (values) => db.query(statements.insertReference).run(...values),
        row: (id) => db.query<FileVariantRow, [string]>(statements.fileReference).get(id),
      },
      { read: direct, write: direct },
    );
  }
}
