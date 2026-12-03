import type { SQL } from "bun";
import type { StorageTransaction } from "../../shared/storage/session.js";
import { MySQLLedger, type MySQLLedgerTransaction } from "../packages/mysql-ledger.js";
import { MySQLFileVariantRepository } from "./mysql-file-variant-repository.js";
import type { VariantStore } from "./ports.js";
import { VariantWorkflow, variantStatements, type VariantRow, type VariantSummaryRow } from "./variant-workflows.js";

export class MySQLVariantRepository extends MySQLLedger implements VariantStore {
  readonly asynchronous = true;
  readonly files: MySQLFileVariantRepository;
  private readonly statements = variantStatements("mysql");
  private readonly write: StorageTransaction<"async"> = { transaction: (work) => this.transaction(async () => work()) };
  private readonly variants = new VariantWorkflow(
    "async",
    {
      insert: (values) => this.query(this.statements.insert).run(...values),
      row: (id) => this.query<VariantRow, [string]>(this.statements.row).get(id),
      summaries: (documentId, project) =>
        this.query<VariantSummaryRow, [string, string | null]>(this.statements.list).all(documentId, project),
      setCurrentReview: async (id, digest, encode) => {
        const row = await this.query<{ id: string }, [string, string]>(
          "SELECT id FROM panda_force_publication_variants WHERE id=? AND digest=? FOR UPDATE",
        ).get(id, digest);
        if (!row) return false;
        // An identical review still records authorization and history even when SQL reports no changed values.
        await this.query("UPDATE panda_force_publication_variants SET review=? WHERE id=?").run(encode(), id);
        return true;
      },
      appendReview: (id, payload, reviewedAt) => this.query(this.statements.appendReview).run(id, payload, reviewedAt),
    },
    {
      read: { transaction: (work) => this.readSnapshot(async () => work()) },
      create: this.write,
      review: this.write,
    },
  );
  readonly create = this.variants.create.bind(this.variants);
  readonly get = this.variants.get.bind(this.variants);
  readonly source = this.variants.source.bind(this.variants);
  readonly list = this.variants.list.bind(this.variants);
  readonly review = this.variants.review.bind(this.variants);

  constructor(pool: SQL, documentTransaction?: MySQLLedgerTransaction) {
    super(pool, "panda_force_publishing_guard", ["createdAt"], documentTransaction);
    this.files = new MySQLFileVariantRepository(pool, documentTransaction);
  }

  public override transaction<T>(work: () => Promise<T>): Promise<T> {
    return super.transaction(work);
  }
}
