import type { DocumentRecord, DocumentSpace } from "../../../shared/documents/contracts.js";
import type { DocumentPlacement } from "../../../shared/documents/placements.js";
import { publicDocumentMetadata } from "../../../shared/sites/metadata.js";
import { SiteProfileError } from "../../../shared/sites/config.js";
import { stableJson } from "../../../shared/stable-json.js";
import { compatibleDocumentLocale } from "../../../shared/documents/locales.js";
import { DocumentError } from "../errors.js";
import { StorageSession, type StorageMode, type StorageValue } from "../../../shared/storage/session.js";
import { documentPath, expectedVersion, localeText, text } from "../validation.js";
import type { PlacementDocuments, PlacementPolicy, PlacementStorage } from "./ports.js";

const uuid = (value: unknown) => {
  const id = text(value, 36);
  if (!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(id)) throw new DocumentError("invalidInput");
  return id;
};

type PlacementFields = Pick<DocumentPlacement, "locale" | "metadata" | "path" | "revisionId">;
type PlacementScope = { document: DocumentRecord; origin: DocumentSpace; target: DocumentSpace };
type PlacementIdentity = Pick<DocumentPlacement, "id" | "documentId" | "spaceId">;

function placementMetadata(input: unknown, locale: string, policy: PlacementPolicy): PlacementFields["metadata"] {
  if (policy.locales && !policy.locales.some((value) => value.toLowerCase() === locale.toLowerCase()))
    throw new DocumentError("sourceEditionMissing");
  try {
    return publicDocumentMetadata(input ?? {}, policy.metadataFields);
  } catch (error) {
    if (error instanceof SiteProfileError) throw new DocumentError("invalidPlacementMetadata");
    throw error;
  }
}

function sameFields({ path, locale, revisionId, metadata }: PlacementFields, fields: PlacementFields) {
  return stableJson({ path, locale, revisionId, metadata }) === stableJson(fields);
}

function requireTargetVersion(input: Record<string, unknown>, target: DocumentSpace) {
  if (input.spaceVersion !== undefined && expectedVersion(input.spaceVersion) !== target.version)
    throw new DocumentError("spaceConflict", 409);
}

/** Configure a saved reference inside the repository's existing transaction and access checks. */
export class DocumentPlacementWorkflow<M extends StorageMode> {
  private session: StorageSession<M>;

  constructor(
    mode: M,
    readonly repository: PlacementStorage<M>,
    private documents: PlacementDocuments<M>,
    private policy?: (id: string) => M extends "sync" ? PlacementPolicy : StorageValue<PlacementPolicy>,
  ) {
    this.session = new StorageSession(mode, { transaction: (work) => repository.atomic(work) }, "placement");
  }

  private scope(documentId: string, spaceId: string): StorageValue<PlacementScope> {
    const { session, documents, repository } = this;
    return session.step(documents.documents.isTrashed(documentId), (trashed) => {
      if (trashed) throw new DocumentError("notFound", 404);
      return session.step(documents.documents.record(documentId), (document) =>
        session.step(documents.space(document.spaceId), (origin) =>
          session.step(documents.space(spaceId), (target) => {
            if (origin.projectId !== target.projectId) throw new DocumentError("notFound", 404);
            if (origin.id === target.id) throw new DocumentError("invalidPlacementTarget");
            return session.step(repository.isLibrary(target.id), (isLibrary) => {
              if (isLibrary) throw new DocumentError("invalidPlacementTarget");
              return { document, origin, target };
            });
          }),
        ),
      );
    });
  }

  private readInput(input: Record<string, unknown>, scope: PlacementScope) {
    const path = documentPath(input.path).normalize("NFC"),
      locale = localeText(input.locale),
      revisionId = input.revisionId === null || input.revisionId === undefined ? null : uuid(input.revisionId);
    return this.session.step(
      this.documents.documents.revision(scope.document.id, revisionId ?? scope.document.revisionId),
      (revision) => {
        if (!compatibleDocumentLocale(revision.locale, locale)) throw new DocumentError("placementLocaleMismatch", 409);
        return this.session.step(this.policy?.(scope.target.id) ?? {}, (policy) => ({
          fields: {
            path,
            locale,
            revisionId,
            metadata: placementMetadata(input.metadata, locale, policy),
          },
          revision,
        }));
      },
    );
  }

  /** Resolve inside the caller's snapshot, rechecking source access and the target policy. */
  resolve(placement: DocumentPlacement) {
    return this.session.run(() => {
      if (placement.deletedAt !== null) throw new DocumentError("notFound", 404);
      return this.session.step(this.scope(placement.documentId, placement.spaceId), (scope) =>
        this.session.step(this.readInput({ ...placement }, scope), ({ revision }) => ({
          document: scope.document,
          revision,
          engine: scope.origin.engine,
        })),
      );
    });
  }

  private authorize(record: DocumentPlacement) {
    return this.session.step(this.documents.space(record.spaceId), (space) => {
      if (space.projectId !== record.projectId) throw new DocumentError("notFound", 404);
      return record;
    });
  }

  get(id: string) {
    return this.session.run(() =>
      this.session.step(this.repository.get(text(id, 128)), (value) => this.authorize(value)),
    );
  }

  private list(kind: "documentId" | "spaceId", id: string) {
    return this.session.step(this.repository.list(kind, id), (placements) =>
      this.session.map(placements, (placement) => this.authorize(placement)),
    );
  }

  listForDocument(id: string) {
    return this.session.run(() =>
      this.session.step(this.documents.detail(text(id, 128)), ({ document }) => this.list("documentId", document.id)),
    );
  }

  listForSpace(id: string) {
    return this.session.run(() =>
      this.session.step(this.documents.space(text(id, 128)), (space) => this.list("spaceId", space.id)),
    );
  }

  private createRecord(
    input: Record<string, unknown>,
    actor: string,
    identity: PlacementIdentity,
    target: DocumentSpace,
    fields: PlacementFields,
  ) {
    const { id, documentId, spaceId } = identity;
    return this.session.step<DocumentPlacement | null, DocumentPlacement>(this.repository.find(id), (existing) => {
      if (existing) {
        return this.session.step(this.authorize(existing), () => {
          if (
            existing.deletedAt === null &&
            existing.documentId === documentId &&
            existing.spaceId === spaceId &&
            sameFields(existing, fields)
          )
            return existing;
          throw new DocumentError("conflict", 409);
        });
      }
      requireTargetVersion(input, target);
      const now = Date.now();
      return this.repository.insert(
        {
          id,
          projectId: target.projectId,
          documentId,
          spaceId,
          ...fields,
          version: 1,
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
        },
        text(actor, 200),
      );
    });
  }

  create(input: Record<string, unknown>, actor: string) {
    return this.session.transaction(() => {
      const id = uuid(input.id),
        documentId = uuid(input.documentId),
        spaceId = uuid(input.spaceId);
      return this.session.step(this.scope(documentId, spaceId), (scope) =>
        this.session.step(this.readInput(input, scope), ({ fields }) =>
          this.createRecord(input, actor, { id, documentId, spaceId }, scope.target, fields),
        ),
      );
    });
  }

  private updateRecord(
    existing: DocumentPlacement,
    input: Record<string, unknown>,
    actor: string,
    scope: PlacementScope,
    fields: PlacementFields,
  ) {
    if (
      (input.documentId !== undefined && input.documentId !== existing.documentId) ||
      (input.spaceId !== undefined && input.spaceId !== existing.spaceId)
    )
      throw new DocumentError("invalidInput");
    const expected = expectedVersion(input.version);
    if (existing.deletedAt === null && existing.version === expected + 1 && sameFields(existing, fields))
      return existing;
    requireTargetVersion(input, scope.target);
    return this.repository.update({ ...existing, ...fields }, expected, text(actor, 200));
  }

  update(id: string, input: Record<string, unknown>, actor: string) {
    return this.session.transaction(() =>
      this.session.step(this.get(id), (existing) =>
        this.session.step(this.scope(existing.documentId, existing.spaceId), (scope) =>
          this.session.step(this.readInput(input, scope), ({ fields }) =>
            this.updateRecord(existing, input, actor, scope, fields),
          ),
        ),
      ),
    );
  }

  remove(id: string, version: unknown, actor: string) {
    return this.session.transaction(() =>
      this.session.step(this.get(id), () => this.repository.remove(id, expectedVersion(version), text(actor, 200))),
    );
  }

  history(id: string) {
    return this.session.run(() => this.session.step(this.get(id), () => this.repository.history(id)));
  }
}
