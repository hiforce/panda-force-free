import type { MySQLReader } from "../database/mysql-transaction-session.js";
import { documentKeyHash } from "./mysql-session.js";
import type { MySQLDocumentSession } from "./mysql-session.js";
import { mysqlRevisionResources, mysqlInsertRevisionResources } from "./mysql-revision-resources.js";
import { randomUUID } from "node:crypto";
import type {
  DocumentDetail,
  DocumentRecord,
  DocumentRevision,
  DocumentPage,
  SourceDocument,
  ImportResult,
  DocumentResourceBinding,
} from "../../shared/documents/contracts.js";
import { DocumentError } from "./errors.js";
import { createDocumentSourceImport } from "./source-import-plan.js";
import type { RichDocumentBody } from "../../shared/documents/rich-body.js";
import { richBodyImageIds } from "../../shared/documents/rich-body.js";
import { stableJson } from "../../shared/stable-json.js";
import { documentHistoryPage, documentHistoryCursor, type DocumentHistorySummary } from "./history-page.js";
import { MySQLDocumentOwnershipRepository } from "./ownership/mysql-repository.js";
import {
  captureDraftRevision,
  documentRevisionValues,
  newDocumentValues,
  planDocumentRevision,
  updatedDocumentValues,
  type DraftRevisionInput,
  type PlannedDocumentRevision,
} from "./revision-write.js";
/** MySQL owns immutable revisions. External source files are never rewritten here. */
export class MySQLDocumentRepository {
  constructor(private db: MySQLDocumentSession) {}
  async record(id: string, reader?: MySQLReader): Promise<DocumentRecord> {
    const document = await this.db.one<DocumentRecord>("SELECT * FROM panda_force_documents WHERE id=?", [id], reader);
    if (!document) throw new DocumentError("notFound", 404);
    return document;
  }
  async get(id: string): Promise<DocumentDetail> {
    return this.db.snapshot(async () => {
      const document = await this.record(id);
      const revision = await this.db.one<DocumentRevision>("SELECT * FROM panda_force_document_revisions WHERE id=?", [
        document.revisionId,
      ]);
      if (!revision) throw new DocumentError("notFound", 404);
      return {
        document,
        revision: {
          ...revision,
          ...(await this.richBody(revision.id)),
          resources: await mysqlRevisionResources(this.db, revision.id),
        },
      };
    });
  }
  async list(spaceId: string, search = "", offset = 0, limit = 50): Promise<DocumentPage> {
    return this.db.snapshot(async () => {
      const needle = search.trim().toLowerCase().slice(0, 200);
      const from =
        "FROM panda_force_documents WHERE spaceId=? AND id NOT IN (SELECT documentId FROM panda_force_document_trash) AND (?='' OR LOCATE(?,lower(title))>0 OR LOCATE(?,lower(path))>0)";
      const total = (await this.db.one<{
        count: number;
      }>("SELECT count(*) AS count " + from, [spaceId, needle, needle, needle]))!.count;
      const documents = await this.db.all<DocumentRecord>("SELECT * " + from + " ORDER BY path,id LIMIT ? OFFSET ?", [
        spaceId,
        needle,
        needle,
        needle,
        limit,
        offset,
      ]);
      return { documents, total, nextOffset: offset + documents.length < total ? offset + documents.length : null };
    });
  }
  async isTrashed(id: string, reader?: MySQLReader) {
    const ownership = await new MySQLDocumentOwnershipRepository(this.db).forDocument(id, reader);
    if (ownership && ownership.kind !== "active") return true;
    return !!(await this.db.one("SELECT 1 FROM panda_force_document_trash WHERE documentId=?", [id], reader));
  }
  async revisions(id: string): Promise<Omit<DocumentRevision, "content">[]> {
    await this.get(id);
    return await this.db.all<Omit<DocumentRevision, "content">>(
      "SELECT id,documentId,number,title,locale,contentHash,createdAt FROM panda_force_document_revisions WHERE documentId=? ORDER BY number DESC LIMIT 100",
      [id],
    );
  }
  async revision(documentId: string, revisionId: string): Promise<DocumentRevision> {
    return this.db.snapshot(async () => {
      const revision = await this.db.one<DocumentRevision>(
        "SELECT * FROM panda_force_document_revisions WHERE documentId=? AND id=?",
        [documentId, revisionId],
      );
      if (!revision) throw new DocumentError("notFound", 404);
      return {
        ...revision,
        ...(await this.richBody(revision.id)),
        resources: await mysqlRevisionResources(this.db, revision.id),
      };
    });
  }
  /** A frozen exclusive version boundary lets transfers read every revision while later saves continue. */
  async historyPage(id: string, beforeVersion: number, limit = 100) {
    documentHistoryPage(beforeVersion, limit);
    return this.db.snapshot(async () => {
      if (beforeVersion > (await this.record(id)).revision + 1) throw new DocumentError("conflict", 409);
      const revisions = await this.db.all<DocumentHistorySummary>(
        "SELECT id,documentId,number,title,locale,contentHash,createdAt FROM panda_force_document_revisions WHERE documentId=? AND number<? ORDER BY number DESC LIMIT ?",
        [id, beforeVersion, limit],
      );
      return { revisions, nextBeforeVersion: documentHistoryCursor(revisions, limit) };
    });
  }
  private async richBody(revisionId: string): Promise<{
    body?: RichDocumentBody;
  }> {
    const row = await this.db.one<{
      body: string;
    }>("SELECT body FROM panda_force_document_rich_revisions WHERE revisionId=?", [revisionId]);
    return row ? { body: JSON.parse(row.body) as RichDocumentBody } : {};
  }
  private async insertRevision(revision: PlannedDocumentRevision) {
    const { documentId, id, input } = revision;
    await this.db.run("INSERT INTO panda_force_document_revisions VALUES (?,?,?,?,?,?,?,?)", [
      ...documentRevisionValues(revision),
    ]);
    if (input.body) {
      for (const imageId of richBodyImageIds(input.body)) {
        const owned = await this.db.one<{
          documentId: string;
        }>("SELECT documentId FROM panda_force_document_assets WHERE id=?", [imageId]);
        if (owned?.documentId !== documentId) throw new DocumentError("invalidImage");
      }
      await this.db.run("INSERT INTO panda_force_document_rich_revisions VALUES (?,?)", [id, stableJson(input.body)]);
    }
  }
  async create(
    spaceId: string,
    path: string,
    input: DraftRevisionInput,
    importedHash: string | null = null,
  ): Promise<DocumentDetail> {
    return await this.db.spaceTransaction(spaceId, async () => {
      if (await this.db.one("SELECT id FROM panda_force_documents WHERE spaceId=? AND path=?", [spaceId, path]))
        throw new DocumentError("duplicate", 409);
      const id = randomUUID();
      const revision = planDocumentRevision(id, 1, captureDraftRevision(input));
      await this.db.run(
        "INSERT INTO panda_force_documents(id,spaceId,path,title,locale,revision,revisionId,contentHash,importedHash,importedRevision,updatedAt,pathHash) VALUES (?,?,?,?,?,1,?,?,?,?,?,?)",
        [...newDocumentValues(spaceId, path, revision, importedHash), documentKeyHash(path)],
      );
      await this.insertRevision(revision);
      return await this.get(id);
    });
  }
  async save(
    id: string,
    expected: number,
    input: DraftRevisionInput,
    importedHash?: string,
    resources?: DocumentResourceBinding[],
  ): Promise<DocumentDetail> {
    return await this.db.transaction(async () => {
      const { document } = await this.get(id);
      if (document.revision !== expected) throw new DocumentError("conflict", 409);
      const draft = captureDraftRevision(input);
      const duplicateLocale = await this.db.one<{
        id: string;
      }>(
        "SELECT d.id FROM panda_force_document_languages own JOIN panda_force_document_languages peer ON peer.groupId=own.groupId JOIN panda_force_documents d ON d.id=peer.documentId WHERE own.documentId=? AND d.id<>? AND lower(d.locale)=lower(?) LIMIT 1",
        [id, id, draft.locale],
      );
      if (duplicateLocale) throw new DocumentError("languageConflict", 409);
      const revision = planDocumentRevision(id, expected + 1, draft);
      await this.insertRevision(revision);
      await mysqlInsertRevisionResources(
        this.db,
        id,
        revision.id,
        resources ?? (await mysqlRevisionResources(this.db, document.revisionId)),
      );
      await this.db.run(
        "UPDATE panda_force_documents SET title=?,locale=?,revision=?,revisionId=?,contentHash=?,importedHash=?,importedRevision=?,updatedAt=? WHERE id=?",
        [...updatedDocumentValues(document, revision, importedHash)],
      );
      return await this.get(id);
    });
  }
  async import(
    spaceId: string,
    sources: SourceDocument[],
    complete = true,
  ): Promise<Omit<ImportResult, "skipped" | "truncated">> {
    return await this.db.transaction(async () => {
      const imported = complete
        ? await this.db.all<DocumentRecord>(
            "SELECT * FROM panda_force_documents WHERE spaceId=? AND importedHash IS NOT NULL",
            [spaceId],
          )
        : [];
      const plan = createDocumentSourceImport(sources, imported);
      for (const source of sources) {
        const current = await this.db.one<DocumentRecord>(
          "SELECT * FROM panda_force_documents WHERE spaceId=? AND path=?",
          [spaceId, source.path],
        );
        const change = plan.classify(source, current);
        if (!change) continue;
        switch (change.kind) {
          case "create":
            await this.create(spaceId, source.path, source, source.hash);
            break;
          case "rename":
            await this.db.run("UPDATE panda_force_documents SET path=?,pathHash=? WHERE id=?", [
              source.path,
              documentKeyHash(source.path),
              change.document.id,
            ]);
            break;
          case "replace":
            await this.save(change.document.id, change.document.revision, source, source.hash);
            break;
        }
      }
      return plan.result;
    });
  }
}
