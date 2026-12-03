import type { Database } from "bun:sqlite";
import type { StorageTransaction } from "../../shared/storage/session.js";
import { FileVariantRepository } from "./file-variant-repository.js";
import type { VariantStore } from "./ports.js";
import { migratePublicationVariants } from "./schema.js";
import { VariantWorkflow, variantStatements, type VariantRow, type VariantSummaryRow } from "./variant-workflows.js";

export class VariantRepository extends VariantWorkflow<"sync"> implements VariantStore {
  readonly files: FileVariantRepository;

  constructor(private readonly db: Database) {
    migratePublicationVariants(db);
    const statements = variantStatements("sqlite");
    const direct: StorageTransaction<"sync"> = { transaction: (work) => work() };
    super(
      "sync",
      {
        insert: (values) => db.query(statements.insert).run(...values),
        row: (id) => db.query<VariantRow, [string]>(statements.row).get(id),
        summaries: (documentId, project) =>
          db.query<VariantSummaryRow, [string, string | null]>(statements.list).all(documentId, project),
        setCurrentReview: (id, digest, encode) =>
          db.query("UPDATE publication_variants SET review=? WHERE id=? AND digest=?").run(encode(), id, digest)
            .changes === 1,
        appendReview: (id, payload, reviewedAt) => db.query(statements.appendReview).run(id, payload, reviewedAt),
      },
      { read: direct, create: direct, review: { transaction: (work) => db.transaction(work).immediate() } },
    );
    this.files = new FileVariantRepository(db);
  }

  transaction<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }
}
