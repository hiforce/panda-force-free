import type { MySQLMetadataContext } from "./mysql-context.js";

import type { KnowledgeAdmission, KnowledgeCatalogProjection } from "../catalog/contracts.js";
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

const statements = knowledgeCatalogStatements("mysql");
/** The workflow's completed receipt is the authority; a self-hashed knowledge file or projection never grants approval. */
export class MySQLKnowledgeCatalogStore {
  constructor(private readonly db: MySQLMetadataContext) {}
  async lookup(owner: string, project: string, taskIds: readonly string[]) {
    return await this.db.atomic(async () => {
      const ids = catalogLookupIds(taskIds);
      if (!ids.length) return decodeCatalogRows([]);
      const rows = await this.db.all<CatalogRow>(statements.lookupBatch(ids.length), [...ids, project, project, owner]);
      const found = new Map(rows.map((row) => [row.taskId, row]));
      // Preserve caller order and the receipt/projection integrity checks.
      return decodeCatalogRows(ids.flatMap((id) => (found.has(id) ? [found.get(id)!] : [])));
    });
  }
  async page(owner: string, project: string, after = "", limit = 128) {
    return await this.db.atomic(async () => {
      requireCatalogPage(after, limit);
      const rows = await this.db.all<CatalogRow>(statements.page, [project, project, owner, after, limit + 1]);
      return catalogPage(rows, limit);
    });
  }
  async list(owner: string, project: string) {
    return await this.db.atomic(async () => {
      const scan = createCatalogScan();
      let after = "";
      for (;;) {
        const page = await this.page(owner, project, after);
        scan.add(page);
        if (!page.next) return scan.selection;
        after = page.next;
      }
    });
  }
  async candidates(after: string, onlyMissing = false) {
    return await this.db.atomic(async () => {
      const rows = await this.db.all<CatalogRow>(statements.candidates(onlyMissing), [after]);
      return decodeCatalogCandidates(rows);
    });
  }
  async current(accepted: KnowledgeAdmission) {
    return await this.db.atomic(async () => {
      const row = await this.db.one<CatalogRow>(statements.current, [
        accepted.taskId,
        accepted.owner,
        accepted.project,
        accepted.outputDigest,
        accepted.inputDigest,
      ]);
      return catalogEntryForReceipt(row, accepted);
    });
  }
  async save(accepted: KnowledgeAdmission, value: KnowledgeCatalogProjection) {
    return await this.db.atomic(async () => {
      const projection = validatedCatalogProjection(accepted, value);
      const row = await this.db.one<CatalogRow>(statements.current, [
        accepted.taskId,
        accepted.owner,
        accepted.project,
        accepted.outputDigest,
        accepted.inputDigest,
      ]);
      if (!matchesCatalogReceipt(row, accepted)) return false;
      await this.db.execute(
        "INSERT INTO panda_force_knowledge_catalog VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE outputDigest=VALUES(outputDigest),projection=VALUES(projection),digest=VALUES(digest)",
        catalogProjectionBindings(accepted, projection),
      );
      return true;
    });
  }
}
