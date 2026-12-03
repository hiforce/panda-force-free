import type { Database } from "bun:sqlite";
import type { KnowledgeAdmission, KnowledgeCatalog, KnowledgeCatalogProjection } from "../catalog/contracts.js";
import {
  type CatalogRow,
  catalogEntryForReceipt,
  catalogPage,
  catalogLookupIds,
  catalogProjectionBindings,
  createCatalogScan,
  decodeCatalogCandidates,
  decodeCatalogRows,
  matchesCatalogReceipt,
  requireCatalogPage,
  validatedCatalogProjection,
} from "./catalog-values.js";
import { knowledgeCatalogStatements } from "./catalog-statements.js";

const statements = knowledgeCatalogStatements("sqlite");
/** The workflow's completed receipt is the authority; a self-hashed knowledge file or projection never grants approval. */
export class KnowledgeCatalogStore implements KnowledgeCatalog {
  constructor(private readonly db: Database) {}
  lookup(owner: string, project: string, taskIds: readonly string[]) {
    const ids = catalogLookupIds(taskIds);
    const query = this.db.query<CatalogRow, [string, string, string, string]>(statements.lookup);
    return this.db
      .transaction(() =>
        decodeCatalogRows(
          ids.flatMap((id) => {
            const row = query.get(id, project, project, owner);
            return row ? [row] : [];
          }),
        ),
      )
      .deferred();
  }
  page(owner: string, project: string, after = "", limit = 128) {
    requireCatalogPage(after, limit);
    const rows = this.db
      .query<CatalogRow, [string, string, string, string, number]>(statements.page)
      .all(project, project, owner, after, limit + 1);
    return catalogPage(rows, limit);
  }
  list(owner: string, project: string) {
    return this.db
      .transaction(() => {
        const scan = createCatalogScan();
        let after = "";
        for (;;) {
          const page = this.page(owner, project, after);
          scan.add(page);
          if (!page.next) return scan.selection;
          after = page.next;
        }
      })
      .deferred();
  }
  candidates(after: string, onlyMissing = false) {
    const rows = this.db.query<CatalogRow, [string]>(statements.candidates(onlyMissing)).all(after);
    return decodeCatalogCandidates(rows);
  }
  current(accepted: KnowledgeAdmission) {
    const row = this.db
      .query<CatalogRow, [string, string, string, string, string]>(statements.current)
      .get(accepted.taskId, accepted.owner, accepted.project, accepted.outputDigest, accepted.inputDigest);
    return catalogEntryForReceipt(row, accepted);
  }
  save(accepted: KnowledgeAdmission, value: KnowledgeCatalogProjection) {
    const projection = validatedCatalogProjection(accepted, value);
    return this.db
      .transaction(() => {
        const row = this.db
          .query<CatalogRow, [string, string, string, string, string]>(statements.current)
          .get(accepted.taskId, accepted.owner, accepted.project, accepted.outputDigest, accepted.inputDigest);
        if (!matchesCatalogReceipt(row, accepted)) return false;
        this.db
          .query(
            "INSERT INTO knowledge_catalog VALUES(?,?,?,?) ON CONFLICT(taskId) DO UPDATE SET outputDigest=excluded.outputDigest,projection=excluded.projection,digest=excluded.digest",
          )
          .run(...catalogProjectionBindings(accepted, projection));
        return true;
      })
      .immediate();
  }
}
