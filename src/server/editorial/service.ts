import type {
  EditorialDetail,
  EditorialMode,
  EditorialProposal,
  EditorialSourceRef,
} from "../../shared/editorial/contracts.js";
import { stableJson } from "../../shared/stable-json.js";
import {
  StorageSession,
  type StorageMode,
  type StorageResult,
  type StorageValue,
} from "../../shared/storage/session.js";
import type { EditorialProcessor, EditorialSources, EditorialProposalStore } from "./ports.js";
import type { EditorialWorkflowSources, EditorialWorkflowStore } from "./workflow-ports.js";
import { EditorialError } from "./errors.js";
import { editorialProject, editorialValue, editorialUuid } from "./input.js";
import { editorialBody } from "./patch.js";
import { EditorialApplications } from "./applications.js";

/** Review coordination never places file IO inside task transactions or runs a publication as a side effect. */
export class EditorialWorkflow<M extends StorageMode> {
  private applications: EditorialApplications<M>;
  constructor(
    private store: EditorialWorkflowStore<M>,
    private sources: EditorialWorkflowSources<M>,
    private processors: ReadonlyMap<EditorialMode, EditorialProcessor>,
  ) {
    this.applications = new EditorialApplications(store, sources);
  }
  private view(owner: string, id: string, current: EditorialSourceRef): StorageValue<EditorialDetail> {
    const { records, metadata } = this.store;
    return metadata.step(records.get(owner, id), ({ proposal, digest, receipt }) =>
      metadata.step(receipt ? null : records.intent(owner, id), (intent) => ({
        proposal,
        digest,
        receipt,
        stale: stableJson(current) !== stableJson(proposal.source),
        ...(intent ? { pending: { selected: intent.selected, appliedAt: intent.appliedAt } } : {}),
      })),
    );
  }
  async detail(owner: string, id: string): Promise<EditorialDetail> {
    owner = editorialValue(owner, 200);
    id = editorialValue(id);
    const stored = await this.store.records.get(owner, id),
      source = stored.proposal.source,
      assertCurrent = await this.sources.authorize(source.documentId, source.projectId);
    await this.applications.recover(owner, stored, assertCurrent);
    const current = await this.sources.current(source.documentId, source.projectId);
    return this.store.metadata.step(assertCurrent(), () => this.view(owner, id, current));
  }
  async list(owner: string, documentId: string, projectId?: string) {
    owner = editorialValue(owner, 200);
    documentId = editorialValue(documentId);
    projectId = editorialProject(projectId);
    const current = await this.sources.current(documentId, projectId);
    const { records, metadata } = this.store;
    return metadata.step(records.list(owner, documentId, projectId), (ids) =>
      metadata.map(ids, (id) => this.view(owner, id, current)),
    );
  }
  async history(owner: string, documentId: string, before: string | null = null, projectId?: string) {
    owner = editorialValue(owner, 200);
    documentId = editorialValue(documentId);
    projectId = editorialProject(projectId);
    const current = await this.sources.current(documentId, projectId),
      page = await this.store.records.historyPage(owner, documentId, before, projectId);
    return {
      reviews: page.reviews.map((review) => ({ ...review, stale: stableJson(review.source) !== stableJson(current) })),
      nextCursor: page.nextCursor,
    };
  }
  async prepare(owner: string, input: Record<string, unknown>): Promise<EditorialDetail> {
    owner = editorialValue(owner, 200);
    if (Object.keys(input).some((key) => !["id", "documentId", "revisionId", "mode", "projectId"].includes(key)))
      throw new EditorialError("invalidInput");
    const id = editorialUuid(input.id),
      documentId = editorialValue(input.documentId),
      revisionId = editorialValue(input.revisionId),
      projectId = editorialProject(input.projectId),
      mode = editorialValue(input.mode) as EditorialMode,
      processor = this.processors.get(mode);
    if (!processor) throw new EditorialError("unsupportedMode");
    await this.sources.current(documentId, projectId);
    const request = stableJson({ documentId, revisionId, mode, ...(projectId === undefined ? {} : { projectId }) });
    if (await this.store.records.existing(owner, id, request)) return this.detail(owner, id);
    const source = await this.sources.revision(documentId, revisionId, projectId);
    if (stableJson(await this.sources.current(documentId, projectId)) !== stableJson(source.ref))
      throw new EditorialError("staleSource", 409);
    const result = processor.prepare(source);
    return await (
      await this.stagePrepared(owner, request, {
        schema: 1,
        id,
        source: source.ref,
        mode,
        ...result,
        createdAt: Date.now(),
      })
    )();
  }
  /** The worker's lease transaction owns the metadata-only commit. */
  async stagePrepared(
    owner: string,
    request: string,
    proposal: EditorialProposal,
  ): Promise<() => StorageResult<M, EditorialDetail>> {
    const { records, metadata } = this.store;
    owner = editorialValue(owner, 200);
    const ref = proposal.source,
      assertCurrent = await this.sources.authorize(ref.documentId, ref.projectId),
      source = await this.sources.revision(ref.documentId, ref.revisionId, ref.projectId),
      current = await this.sources.current(ref.documentId, ref.projectId);
    if (stableJson(source.ref) !== stableJson(ref)) throw new EditorialError("staleSource", 409);
    if (proposal.edits.length) editorialBody(source.body, proposal.edits);
    return () =>
      metadata.transaction(() =>
        metadata.step(assertCurrent(), () =>
          metadata.step(records.existing(owner, proposal.id, request), (existing) =>
            metadata.step(existing ? undefined : records.create(owner, request, proposal), () =>
              this.view(owner, proposal.id, current),
            ),
          ),
        ),
      );
  }
  async recordPrepared(owner: string, request: string, proposal: EditorialProposal): Promise<EditorialDetail> {
    return await (
      await this.stagePrepared(owner, request, proposal)
    )();
  }
  accept(owner: string, input: Record<string, unknown>) {
    return this.applications.accept(owner, input);
  }
}

export class EditorialService extends EditorialWorkflow<"sync"> {
  constructor(
    repository: EditorialProposalStore,
    sources: EditorialSources,
    processors: ReadonlyMap<EditorialMode, EditorialProcessor>,
  ) {
    const metadata = new StorageSession("sync", repository, "editorial");
    super({ records: repository, metadata, proposal: () => metadata }, sources, processors);
  }
}
