import type { Database } from "bun:sqlite";
import { StorageSession } from "../../shared/storage/session.js";
import type { DocumentService } from "./service.js";
import type { DocumentPlacements } from "./placements/service.js";
import type { DocumentSpaceSnapshot, SpaceSnapshotLimits } from "./snapshot-port.js";
import { DocumentSnapshotWorkflow } from "./snapshot-workflow.js";

export type { DocumentSpaceSnapshot, SpaceDocumentSelection } from "./snapshot-port.js";

export interface DocumentSpaceSnapshotPort {
  capture(spaceId: string, locale: string, limits: SpaceSnapshotLimits): DocumentSpaceSnapshot;
}

export class DocumentSpaceSnapshots extends DocumentSnapshotWorkflow<"sync"> implements DocumentSpaceSnapshotPort {
  constructor(db: Database, service: DocumentService, placements: DocumentPlacements) {
    super(new StorageSession("sync", { transaction: (work) => db.transaction(work)() }, "document snapshot"), {
      space: (id) => service.space(id),
      list: (id, limit) => service.documents.list(id, "", 0, limit),
      placements: (id) => placements.listForSpace(id),
      record: (id) => service.documents.record(id),
      revision: (id, revisionId) => service.documents.revision(id, revisionId),
      volume: ({ documentId, revisionId }) =>
        db
          .query<{ bytes: number }, [string, string]>(
            "SELECT length(CAST(r.content AS BLOB))+coalesce(length(CAST(b.body AS BLOB)),0) AS bytes FROM document_revisions r LEFT JOIN document_rich_revisions b ON b.revisionId=r.id WHERE r.documentId=? AND r.id=?",
          )
          .get(documentId, revisionId),
      resolve: (placement) => placements.resolve(placement),
    });
  }
}
