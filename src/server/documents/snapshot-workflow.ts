import { metadataFailure } from "../../shared/async-value.js";
import type {
  DocumentPage,
  DocumentRecord,
  DocumentRevision,
  DocumentRevisionReference,
  DocumentSpace,
} from "../../shared/documents/contracts.js";
import type { DocumentPlacement } from "../../shared/documents/placements.js";
import type { StorageMode, StorageResult, StorageSession, StorageValue } from "../../shared/storage/session.js";
import { DocumentError } from "./errors.js";
import type { DocumentSpaceSnapshot, SpaceDocumentSelection, SpaceSnapshotLimits } from "./snapshot-port.js";
import { localeText } from "./validation.js";

type ChosenRevision = Pick<DocumentRevisionReference, "documentId" | "revisionId">;
type ResolvedPlacement = Pick<SpaceDocumentSelection, "document" | "revision" | "engine">;

export interface SnapshotRows<M extends StorageMode> {
  space(id: string): StorageResult<M, DocumentSpace>;
  list(id: string, limit: number): StorageResult<M, DocumentPage>;
  placements(id: string): StorageResult<M, DocumentPlacement[]>;
  record(id: string): StorageResult<M, DocumentRecord>;
  revision(id: string, revisionId: string): StorageResult<M, DocumentRevision>;
  volume(revision: ChosenRevision): StorageResult<M, { bytes: number } | null>;
  resolve(placement: DocumentPlacement): StorageResult<M, ResolvedPlacement>;
}

function finishSnapshot(space: DocumentSpace, documents: SpaceDocumentSelection[]): DocumentSpaceSnapshot {
  const paths = new Set<string>();
  for (const selection of documents) {
    const path = selection.path.normalize("NFC").toLowerCase();
    if (paths.has(path)) throw new DocumentError("placementPathConflict", 409);
    paths.add(path);
  }
  documents.sort((first, second) =>
    first.path < second.path
      ? -1
      : first.path > second.path
        ? 1
        : first.document.id.localeCompare(second.document.id, "en"),
  );
  return { space, documents };
}

/** Freeze heads and count the chosen representations before fetching revision bodies. */
export class DocumentSnapshotWorkflow<M extends StorageMode> {
  constructor(
    private readonly session: StorageSession<M>,
    private readonly rows: SnapshotRows<M>,
  ) {}

  capture(spaceId: string, language: string, limits: SpaceSnapshotLimits): StorageResult<M, DocumentSpaceSnapshot> {
    return this.session.run(() => {
      if (
        !Number.isSafeInteger(limits.documents) ||
        limits.documents < 1 ||
        !Number.isSafeInteger(limits.bytes) ||
        limits.bytes < 1
      )
        throw new DocumentError("invalidInput");
      const locale = localeText(language).toLowerCase();
      return this.session.transaction(() =>
        this.session.step(this.rows.space(spaceId), (space) =>
          this.session.step(this.rows.list(spaceId, limits.documents + 1), (own) =>
            this.session.step(this.rows.placements(spaceId), (references) =>
              this.captureSelection(space, own, references, locale, limits),
            ),
          ),
        ),
      );
    });
  }

  private captureSelection(
    space: DocumentSpace,
    own: DocumentPage,
    references: DocumentPlacement[],
    locale: string,
    limits: SpaceSnapshotLimits,
  ) {
    if (own.total + references.length > limits.documents) throw new DocumentError("tooLarge", 413);
    const records = own.documents.filter((document) => document.locale.toLowerCase() === locale);
    const selected = references.filter((placement) => placement.locale.toLowerCase() === locale);
    const revisions: ChosenRevision[] = records.map((document) => ({
      documentId: document.id,
      revisionId: document.revisionId,
    }));
    const prepare = this.session.sequence(selected, (placement) =>
      this.session.step(this.rows.record(placement.documentId), (source) => {
        revisions.push({ documentId: source.id, revisionId: placement.revisionId ?? source.revisionId });
      }),
    );
    return this.session.step(prepare, () =>
      this.session.step(this.assertVolume(revisions, selected, limits.bytes), () =>
        this.collect(space, records, selected),
      ),
    );
  }

  private assertVolume(revisions: ChosenRevision[], placements: DocumentPlacement[], limit: number) {
    let bytes = placements.reduce((sum, placement) => sum + Buffer.byteLength(JSON.stringify(placement.metadata)), 0);
    return this.session.sequence(revisions, (revision) =>
      this.session.step(this.rows.volume(revision), (volume) => {
        if (!volume) throw new DocumentError("placementSourceUnavailable", 409);
        bytes += volume.bytes;
        if (bytes > limit) throw new DocumentError("tooLarge", 413);
      }),
    );
  }

  private collect(
    space: DocumentSpace,
    records: DocumentRecord[],
    placements: DocumentPlacement[],
  ): StorageValue<DocumentSpaceSnapshot> {
    const originals = this.session.map(records, (document) =>
      this.session.step(this.rows.revision(document.id, document.revisionId), (revision): SpaceDocumentSelection => ({
        document,
        revision,
        engine: space.engine,
        path: document.path,
        locale: document.locale,
      })),
    );
    return this.session.step(originals, (documents) => {
      const read = this.session.sequence(placements, (placement) =>
        this.session.step(this.placement(placement), (selection) => {
          documents.push(selection);
        }),
      );
      return this.session.step(read, () => finishSnapshot(space, documents));
    });
  }

  private placement(placement: DocumentPlacement) {
    const resolved = metadataFailure(
      () => this.rows.resolve(placement),
      (error) => {
        if (error instanceof DocumentError && error.code === "notFound")
          throw new DocumentError("placementSourceUnavailable", 409);
        throw error;
      },
    );
    return this.session.step(resolved, (selection): SpaceDocumentSelection => ({
      ...selection,
      path: placement.path,
      locale: placement.locale,
      metadata: placement.metadata,
      placement: { id: placement.id, version: placement.version },
    }));
  }
}
