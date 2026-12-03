import type { DocumentDetail, DocumentRecord, DocumentRevision } from "../../shared/documents/contracts.js";
import { DocumentApiError, type documentApi } from "./api.js";
import type { DocumentPublicationActions } from "./action-port.js";
import {
  acknowledgeDocumentSave,
  DocumentSaveSchedule,
  isDraftChanged,
  revisionDraft,
  type DocumentDraft,
  type DocumentDrafts,
} from "./drafts.js";

/** A revision editor owns local recovery and optimistic writes for one selected document. */
export class RevisionEditorSession {
  private working: DocumentDraft;
  private recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly autosave = new DocumentSaveSchedule();
  private failures = 0;
  private closed = false;
  operation: "save" | "images" | null = null;

  constructor(
    private saved: DocumentDetail,
    private recovery: Pick<DocumentDrafts, "read" | "write" | "clear">,
  ) {
    const recovered = recovery.read(saved.document.id);
    this.working = recovered && isDraftChanged(recovered, saved) ? recovered : revisionDraft(saved);
    if (!this.changed) recovery.clear(saved.document.id);
  }
  get detail() {
    return this.saved;
  }
  get draft() {
    return this.working;
  }
  get id() {
    return this.saved.document.id;
  }
  get changed() {
    return isDraftChanged(this.working, this.saved);
  }
  get conflict() {
    return this.working.revision !== this.saved.document.revision;
  }
  close() {
    this.closed = true;
    this.autosave.cancel();
    clearTimeout(this.recoveryTimer);
  }
  update(patch: Partial<DocumentDraft>) {
    this.working = { ...this.working, ...patch };
  }
  persist() {
    clearTimeout(this.recoveryTimer);
    if (this.changed) this.recovery.write(this.id, { ...this.working });
    else this.recovery.clear(this.id);
  }
  scheduleRecovery() {
    clearTimeout(this.recoveryTimer);
    this.recoveryTimer = setTimeout(() => this.persist(), 250);
  }
  scheduleAutosave(enabled: boolean, uploading: boolean, save: () => void) {
    const eligible = enabled && this.changed && !uploading && !this.conflict;
    const delay = Math.max(1200, Math.min(30000, 1000 * 2 ** Math.min(this.failures, 5)));
    this.autosave.update(delay, eligible ? save : null);
  }
  rebaseDraft(detail: DocumentDetail) {
    this.saved = detail;
    this.update({ revision: detail.document.revision });
  }
  stageHistory(revision: DocumentRevision) {
    this.working = {
      revision: this.saved.document.revision,
      title: revision.title,
      locale: revision.locale,
      content: revision.content,
      ...(revision.body ? { body: revision.body } : {}),
      updatedAt: Date.now(),
    };
  }
  acceptRename(record: DocumentRecord) {
    if (
      this.id !== record.id ||
      this.changed ||
      record.contentHash !== this.saved.document.contentHash ||
      record.locale !== this.saved.document.locale ||
      record.revision < this.saved.document.revision
    )
      return false;
    this.saved = {
      ...this.saved,
      document: record,
      revision: {
        ...this.saved.revision,
        id: record.revisionId,
        number: record.revision,
        title: record.title,
        createdAt: record.updatedAt,
      },
    };
    this.update({ title: record.title, revision: record.revision });
    return true;
  }
  async publish(
    publishing: DocumentPublicationActions,
    latest: typeof documentApi.detail,
    apply: (result: { kind: "staged" } | { kind: "revision"; detail: DocumentDetail }) => void,
  ) {
    if (this.changed) return;
    const result = await publishing.open(this.saved.document, { richtext: !!this.working.body });
    if (!result || this.closed) return;
    const base = result.kind === "markdown-draft" ? result.base : result.receipt.source;
    if (
      base.documentId !== this.id ||
      base.revisionId !== this.saved.document.revisionId ||
      base.sourceHash !== this.saved.document.contentHash ||
      base.version !== this.working.revision ||
      this.changed
    )
      throw new DocumentApiError(409, { messageId: "documents.conflict" });
    if (result.kind === "markdown-draft") {
      if (this.working.body) throw new DocumentApiError(400, { messageId: "documents.invalidRichBody" });
      this.update({ content: result.content, updatedAt: Date.now() });
      this.persist();
      return apply({ kind: "staged" });
    }
    const applied = result.receipt.applied;
    if (applied.documentId !== this.id || applied.version <= base.version)
      throw new DocumentApiError(409, { messageId: "documents.conflict" });
    const fresh = await latest(this.id);
    if (this.closed) return;
    if (this.changed || fresh.document.revision < applied.version)
      throw new DocumentApiError(409, { messageId: "documents.conflict" });
    apply({ kind: "revision", detail: fresh });
  }
  async save(
    api: Pick<typeof documentApi, "detail" | "save">,
    restoreRevisionId: string | undefined,
    lifecycle: { changed(): void; saved(detail: DocumentDetail): void; error(reason: unknown): void; settled(): void },
  ) {
    if (this.closed || this.operation || (!restoreRevisionId && !this.changed)) return;
    this.persist();
    const submitted = { ...this.working };
    this.operation = "save";
    lifecycle.changed();
    try {
      const saved = await api.save(this.id, { ...submitted, ...(restoreRevisionId ? { restoreRevisionId } : {}) });
      if (this.closed) return;
      this.saved = saved;
      this.failures = 0;
      this.working = acknowledgeDocumentSave(this.working, submitted, saved);
      lifecycle.saved(saved);
    } catch (reason) {
      if (this.closed) return;
      this.failures++;
      if (reason instanceof DocumentApiError && reason.status === 409) {
        const latest = await api.detail(this.id);
        if (this.closed) return;
        this.saved = latest;
      }
      lifecycle.error(reason);
    } finally {
      if (!this.closed) {
        this.operation = null;
        lifecycle.settled();
      }
    }
  }
}
