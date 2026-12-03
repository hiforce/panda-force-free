import type { Database } from "bun:sqlite";
import type { DocumentDetail, SourceDocument } from "../../../shared/documents/contracts.js";
import type { DocumentRepository } from "../document-repository.js";
import type { DocumentAssetRepository } from "../asset-repository.js";
import type { StagedImage } from "./images.js";
import { insertRevisionResources } from "../revision-resources.js";
import { DocumentError } from "../errors.js";
import { matchesImportedRevision, planIngestedResources } from "./resource-plan.js";

/** Commits source revisions and their staged resource ownership in one SQLite transaction. */
export class DocumentIngestionRepository {
  constructor(
    private db: Database,
    private documents: DocumentRepository,
    private assets: DocumentAssetRepository,
  ) {}
  private apply(detail: DocumentDetail, images: StagedImage[], unpublishedRevision: boolean) {
    const { document, revision } = detail;
    const plan = planIngestedResources(detail, images, this.assets.list(document.id), unpublishedRevision);
    for (const asset of plan.assets) this.assets.create({ ...asset, createdAt: Date.now() });
    const imported = plan.assets.length;
    if (plan.action === "none") return { detail, imported, changed: false };
    if (plan.action === "replace") {
      // Only a revision created earlier in this same transaction can receive bindings in place.
      this.db.query("DELETE FROM document_revision_assets WHERE revisionId=?").run(revision.id);
      insertRevisionResources(this.db, document.id, revision.id, plan.resources);
      return { detail: this.documents.get(document.id), imported, changed: true };
    }
    return {
      detail: this.documents.save(document.id, document.revision, revision, plan.importedHash, plan.resources),
      imported,
      changed: true,
    };
  }
  import(
    space: string,
    sources: SourceDocument[],
    staged: ReadonlyMap<string, StagedImage[]>,
    complete: boolean,
    version?: number,
  ) {
    return this.db
      .transaction(() => {
        this.checkSpace(space, version);
        const previous = new Set(
          this.db
            .query<{ revisionId: string }, [string]>("SELECT revisionId FROM documents WHERE spaceId=?")
            .all(space)
            .map((row) => row.revisionId),
        );
        const result = this.documents.import(space, sources, complete);
        let imported = 0,
          updatedDocuments = 0;
        for (const source of sources) {
          const row = this.db
            .query<{ id: string }, [string, string]>("SELECT id FROM documents WHERE spaceId=? AND path=?")
            .get(space, source.path);
          if (!row) continue;
          const detail = this.documents.get(row.id),
            document = detail.document;
          if (!matchesImportedRevision(document, source.hash)) continue;
          const applied = this.apply(detail, staged.get(source.path) || [], !previous.has(document.revisionId));
          imported += applied.imported;
          if (applied.changed) updatedDocuments++;
        }
        return { ...result, assets: { imported, updatedDocuments } };
      })
      .immediate();
  }
  update(document: string, expected: number, images: StagedImage[], version?: number) {
    return this.db
      .transaction(() => {
        const detail = this.documents.get(document);
        this.checkSpace(detail.document.spaceId, version);
        if (detail.document.revision !== expected) throw new DocumentError("conflict", 409);
        return this.apply(detail, images, false);
      })
      .immediate();
  }
  private checkSpace(id: string, version?: number) {
    if (
      version !== undefined &&
      this.db.query<{ version: number }, [string]>("SELECT version FROM document_spaces WHERE id=?").get(id)
        ?.version !== version
    )
      throw new DocumentError("spaceConflict", 409);
  }
}
