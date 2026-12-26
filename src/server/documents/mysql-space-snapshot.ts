import { StorageSession } from "../../shared/storage/session.js";
import type { MySQLDocumentSession } from "./mysql-session.js";
import type { MySQLDocumentService } from "./mysql-service.js";
import type { MySQLDocumentPlacements } from "./placements/mysql-service.js";
import type { DocumentSpaceSnapshot, SpaceSnapshotLimits } from "./snapshot-port.js";
import { DocumentSnapshotWorkflow } from "./snapshot-workflow.js";

export type { DocumentSpaceSnapshot, SpaceDocumentSelection } from "./snapshot-port.js";

export interface MySQLDocumentSpaceSnapshotPort {
  capture(spaceId: string, locale: string, limits: SpaceSnapshotLimits): Promise<DocumentSpaceSnapshot>;
}

export class MySQLDocumentSpaceSnapshots
  extends DocumentSnapshotWorkflow<"async">
  implements MySQLDocumentSpaceSnapshotPort
{
  constructor(db: MySQLDocumentSession, service: MySQLDocumentService, placements: MySQLDocumentPlacements) {
    super(new StorageSession("async", { transaction: (work) => db.snapshot(work) }, "document snapshot"), {
      space: (id) => service.space(id),
      list: (id, limit) => service.documents.list(id, "", 0, limit),
      placements: (id) => placements.listForSpace(id),
      record: (id) => service.documents.record(id),
      revision: (id, revisionId) => service.documents.revision(id, revisionId),
      volume: ({ documentId, revisionId }) =>
        db.one<{ bytes: number }>(
          "SELECT OCTET_LENGTH(r.content)+coalesce(OCTET_LENGTH(b.body),0) AS bytes FROM panda_force_document_revisions r LEFT JOIN panda_force_document_rich_revisions b ON b.revisionId=r.id WHERE r.documentId=? AND r.id=?",
          [documentId, revisionId],
        ),
      resolve: (placement) => placements.resolve(placement),
    });
  }
}
