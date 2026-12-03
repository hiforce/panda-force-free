import type { MySQLDocumentSession } from "../mysql-session.js";
import type { DocumentDetail, SourceDocument } from "../../../shared/documents/contracts.js";
import type { MySQLDocumentRepository } from "../mysql-document-repository.js";
import type { MySQLDocumentAssetRepository } from "../mysql-asset-repository.js";
import type { StagedImage } from "./images.js";
import { mysqlInsertRevisionResources } from "../mysql-revision-resources.js";
import { DocumentError } from "../errors.js";
import { matchesImportedRevision, planIngestedResources } from "./resource-plan.js";

/** Commits source revisions and their staged resource ownership in one MySQL transaction. */
export class MySQLDocumentIngestionRepository {
  constructor(
    private db: MySQLDocumentSession,
    private documents: MySQLDocumentRepository,
    private assets: MySQLDocumentAssetRepository,
  ) {}
  private async apply(detail: DocumentDetail, images: StagedImage[], unpublishedRevision: boolean) {
    const { document, revision } = detail;
    const plan = planIngestedResources(detail, images, await this.assets.list(document.id), unpublishedRevision);
    for (const asset of plan.assets) await this.assets.create({ ...asset, createdAt: Date.now() });
    const imported = plan.assets.length;
    if (plan.action === "none") return { detail, imported, changed: false };
    if (plan.action === "replace") {
      // Only a revision created earlier in this same transaction can receive bindings in place.
      await this.db.run("DELETE FROM panda_force_document_revision_assets WHERE revisionId=?", [revision.id]);
      await mysqlInsertRevisionResources(this.db, document.id, revision.id, plan.resources);
      return { detail: await this.documents.get(document.id), imported, changed: true };
    }
    return {
      detail: await this.documents.save(document.id, document.revision, revision, plan.importedHash, plan.resources),
      imported,
      changed: true,
    };
  }
  async import(
    space: string,
    sources: SourceDocument[],
    staged: ReadonlyMap<string, StagedImage[]>,
    complete: boolean,
    version?: number,
  ) {
    return await this.db.transaction(async () => {
      await this.checkSpace(space, version);
      const previous = new Set(
        (
          await this.db.all<{
            revisionId: string;
          }>("SELECT revisionId FROM panda_force_documents WHERE spaceId=?", [space])
        ).map((row) => row.revisionId),
      );
      const result = await this.documents.import(space, sources, complete);
      let imported = 0,
        updatedDocuments = 0;
      for (const source of sources) {
        const row = await this.db.one<{
          id: string;
        }>("SELECT id FROM panda_force_documents WHERE spaceId=? AND path=?", [space, source.path]);
        if (!row) continue;
        const detail = await this.documents.get(row.id),
          document = detail.document;
        if (!matchesImportedRevision(document, source.hash)) continue;
        const applied = await this.apply(detail, staged.get(source.path) || [], !previous.has(document.revisionId));
        imported += applied.imported;
        if (applied.changed) updatedDocuments++;
      }
      return { ...result, assets: { imported, updatedDocuments } };
    });
  }
  async update(document: string, expected: number, images: StagedImage[], version?: number) {
    return await this.db.transaction(async () => {
      const detail = await this.documents.get(document);
      await this.checkSpace(detail.document.spaceId, version);
      if (detail.document.revision !== expected) throw new DocumentError("conflict", 409);
      return await this.apply(detail, images, false);
    });
  }
  private async checkSpace(id: string, version?: number) {
    if (
      version !== undefined &&
      (
        await this.db.one<{
          version: number;
        }>("SELECT version FROM panda_force_document_spaces WHERE id=?", [id])
      )?.version !== version
    )
      throw new DocumentError("spaceConflict", 409);
  }
}
