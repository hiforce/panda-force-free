import type {
  DocumentDetail,
  DocumentPage,
  DocumentRecord,
  DocumentResourceBinding,
  DocumentRevision,
  DocumentSpace,
} from "../../shared/documents/contracts.js";
import { stableJson } from "../../shared/stable-json.js";
import { StorageEvaluation, type StorageMode, type StorageResult } from "../../shared/storage/session.js";
import { DocumentError } from "./errors.js";
import { richDocumentInput } from "./rich-codec.js";
import { contentText, documentPath, expectedVersion, localeText, text } from "./validation.js";

type Draft = Pick<DocumentRevision, "title" | "locale" | "content" | "body">;
type Source = Pick<DocumentSpace, "engine" | "sourceMode">;

interface DocumentRecords<M extends StorageMode, Reader> {
  isTrashed(id: string, reader?: Reader): StorageResult<M, boolean>;
  record(id: string, reader?: Reader): StorageResult<M, DocumentRecord>;
  get(id: string): StorageResult<M, DocumentDetail>;
  list(space: string, search: string, offset: number): StorageResult<M, DocumentPage>;
  revision(id: string, revision: string): StorageResult<M, DocumentRevision>;
  create(space: string, path: string, draft: Draft): StorageResult<M, DocumentDetail>;
  save(
    id: string,
    expected: number,
    draft: Draft,
    importedHash?: string,
    resources?: DocumentResourceBinding[],
  ): StorageResult<M, DocumentDetail>;
}

interface DocumentSpaces<M extends StorageMode, Reader> {
  get(id: string, reader?: Reader): StorageResult<M, DocumentSpace>;
  list(project: string): StorageResult<M, DocumentSpace[]>;
}

function draftInput(value: Record<string, unknown>): Draft {
  return {
    title: text(value.title, 200),
    locale: localeText(value.locale),
    ...(value.body !== undefined ? richDocumentInput(value.body) : { content: contentText(value.content) }),
  };
}

function withSource(detail: DocumentDetail, { engine, sourceMode }: Source) {
  return { ...detail, engine, sourceMode };
}

/** Authorizes legacy document access and revisions while repository adapters own transactions and locking. */
export class DocumentWorkflows<M extends StorageMode, Reader = void> {
  private readonly flow: StorageEvaluation<M>;

  constructor(
    mode: M,
    private readonly spaceStore: DocumentSpaces<M, Reader>,
    private readonly records: DocumentRecords<M, Reader>,
    private readonly projectAccess: (id: string, reader?: Reader) => unknown,
  ) {
    this.flow = new StorageEvaluation(mode, "document");
  }

  private permittedSpace(id: string, reader?: Reader) {
    return this.flow.step(this.spaceStore.get(id, reader), (space) =>
      this.flow.step(this.projectAccess(space.projectId, reader), () => space),
    );
  }

  space(id: string) {
    return this.flow.run(() => this.permittedSpace(id));
  }

  listSpaces(projectId: string) {
    return this.flow.run(() =>
      this.flow.step(this.projectAccess(text(projectId, 128)), () => this.spaceStore.list(projectId)),
    );
  }

  listDocuments(spaceId: string, search: string, offset: number) {
    return this.flow.run(() =>
      this.flow.step(this.permittedSpace(spaceId), () => {
        if (!Number.isSafeInteger(offset) || offset < 0) throw new DocumentError("invalidInput");
        return this.records.list(spaceId, search, offset);
      }),
    );
  }

  /** Authorize metadata without hydrating rich bodies. Keep every read on the supplied reader. */
  record(id: string, options?: { includeTrashed?: boolean; reader?: Reader }) {
    return this.flow.run(() => {
      const reader = options?.reader;
      const trash = options?.includeTrashed ? false : this.records.isTrashed(id, reader);
      return this.flow.step(trash, (trashed) => {
        if (trashed) throw new DocumentError("notFound", 404);
        return this.flow.step(this.records.record(id, reader), (record) =>
          this.flow.step(this.permittedSpace(record.spaceId, reader), () => record),
        );
      });
    });
  }

  detail(id: string) {
    return this.flow.run(() =>
      this.flow.step(this.record(id), (record) =>
        this.flow.step(this.records.get(id), (detail) =>
          this.flow.step(this.spaceStore.get(record.spaceId), (space) => withSource(detail, space)),
        ),
      ),
    );
  }

  createDocument(value: Record<string, unknown>) {
    return this.flow.run(() => {
      const spaceId = text(value.spaceId, 128);
      return this.flow.step(this.permittedSpace(spaceId), (space) =>
        this.flow.step(this.records.create(spaceId, documentPath(value.path), draftInput(value)), (detail) =>
          withSource(detail, space),
        ),
      );
    });
  }

  saveDocument(id: string, value: Record<string, unknown>) {
    return this.flow.run(() =>
      this.flow.step(this.detail(id), (current) => {
        const input = draftInput(value);
        if (value.restoreRevisionId !== undefined)
          return this.flow.step(this.records.revision(id, text(value.restoreRevisionId, 128)), (original) =>
            this.restoreRevision(id, current, input, original, value),
          );
        if (current.revision.body && value.body === undefined) throw new DocumentError("invalidRichBody");
        return this.flow.step(this.records.save(id, expectedVersion(value.revision), input), (saved) =>
          withSource(saved, current),
        );
      }),
    );
  }

  private restoreRevision(
    id: string,
    current: Source,
    input: Draft,
    original: DocumentRevision,
    value: Record<string, unknown>,
  ) {
    if (original.title !== input.title || original.locale !== input.locale || original.content !== input.content)
      throw new DocumentError("invalidInput");
    if (value.body !== undefined && stableJson(input.body) !== stableJson(original.body))
      throw new DocumentError("invalidRichBody");
    return this.flow.step(
      this.records.save(
        id,
        expectedVersion(value.revision),
        { ...input, body: original.body },
        undefined,
        original.resources || [],
      ),
      (saved) => withSource(saved, current),
    );
  }

  /** A navigation rename preserves the stored body, Markdown projection and resource bindings. */
  renameDocument(id: string, title: string, revision: number) {
    return this.flow.run(() => {
      const name = text(title, 200);
      const expected = expectedVersion(revision);
      return this.flow.step(this.detail(id), (current) => {
        if (current.document.revision !== expected) throw new DocumentError("conflict", 409);
        if (current.document.title === name) return current;
        const { locale, content, body } = current.revision;
        return this.flow.step(this.records.save(id, expected, { title: name, locale, content, body }), (saved) =>
          withSource(saved, current),
        );
      });
    });
  }
}
