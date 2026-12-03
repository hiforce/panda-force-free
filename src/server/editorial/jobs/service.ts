import { randomUUID } from "node:crypto";
import { stableJson } from "../../../shared/stable-json.js";
import type { EditorialJob } from "../../../shared/editorial/jobs.js";
import { EditorialError } from "../errors.js";
import type { MetadataStore } from "../../../shared/async-value.js";
import { StorageSession, type StorageMode } from "../../../shared/storage/session.js";
import type { EditorialSources } from "../ports.js";
import type { EditorialSourceGuard } from "../workflow-ports.js";
import type { EditorialModel } from "../model/contracts.js";
import type { EditorialJobRecords, EditorialJobStore } from "./contracts.js";
import { editorialValue as field, editorialUuid as uuid, editorialProject } from "../input.js";

type JobRecords = Pick<EditorialJobRecords, "get" | "existing" | "create" | "list" | "cancel" | "retried" | "retry">;
interface JobSources extends Pick<EditorialSources, "revision" | "current"> {
  authorize(documentId: string, projectId?: string): EditorialSourceGuard | Promise<EditorialSourceGuard>;
}

/** Submission freezes source identity before queueing; file IO is never part of the queue transaction. */
export class EditorialJobWorkflow<M extends StorageMode> {
  constructor(
    private repository: MetadataStore<JobRecords>,
    private session: StorageSession<M>,
    private sources: JobSources,
    private models: ReadonlyMap<string, EditorialModel>,
    private now: () => number = Date.now,
    private readonly runtimes?: import("../model/runtime.js").EditorialRuntimePort,
  ) {}
  async submit(owner: string, input: Record<string, unknown>): Promise<EditorialJob> {
    if (
      Object.keys(input).some(
        (key) =>
          ![
            "id",
            "documentId",
            "revisionId",
            "profileId",
            "mode",
            "projectId",
            "runtimeId",
            "model",
            "effort",
          ].includes(key),
      )
    )
      throw new EditorialError("invalidInput");
    owner = field(owner, 200);
    const id = uuid(input.id),
      documentId = field(input.documentId),
      revisionId = field(input.revisionId),
      profileId = field(input.profileId),
      projectId = editorialProject(input.projectId),
      mode = input.mode;
    if (mode !== "proofread" && mode !== "rewrite") throw new EditorialError("unsupportedMode");
    const assertCurrent = await this.sources.authorize(documentId, projectId),
      request = stableJson({
        documentId,
        revisionId,
        profileId,
        mode,
        ...(input.runtimeId === undefined
          ? {}
          : { runtimeId: input.runtimeId, model: input.model, effort: input.effort }),
        ...(projectId === undefined ? {} : { projectId }),
      });
    const existing = await this.repository.existing(owner, id, request);
    if (existing) return this.session.step(assertCurrent(), () => existing.job);
    const model =
      input.runtimeId !== undefined && this.runtimes
        ? {
            profile: await this.runtimes.resolve(owner, {
              runtimeId: field(input.runtimeId, 64),
              model: input.model === undefined || input.model === "" ? "" : field(input.model, 128),
              effort: input.effort === undefined || input.effort === "" ? "" : field(input.effort, 64),
            }),
          }
        : this.models.get(profileId);
    if (!model || model.profile.id !== profileId) throw new EditorialError("unavailable", 503);
    const source = await this.sources.revision(documentId, revisionId, projectId);
    if (stableJson(await this.sources.current(documentId, projectId)) !== stableJson(source.ref))
      throw new EditorialError("staleSource", 409);
    const { session, repository } = this;
    return await session.transaction(() =>
      session.step(assertCurrent(), () =>
        session.step(repository.existing(owner, id, request), (previous) => {
          if (previous) return previous.job;
          return session.step(
            repository.create(
              owner,
              request,
              {
                schema: 1,
                id,
                proposalId: randomUUID(),
                source: { ref: structuredClone(source.ref) },
                mode,
                profile: structuredClone(model.profile),
              },
              this.now(),
            ),
            ({ job }) => job,
          );
        }),
      ),
    );
  }
  async detail(owner: string, id: string): Promise<EditorialJob> {
    owner = field(owner, 200);
    id = field(id);
    const record = await this.repository.get(owner, id),
      ref = record.job.source,
      assertCurrent = await this.sources.authorize(ref.documentId, ref.projectId);
    return this.session.step(assertCurrent(), () =>
      this.session.step(this.repository.get(owner, id), ({ job }) => job),
    );
  }
  async list(owner: string, documentId: string, projectId?: string): Promise<EditorialJob[]> {
    owner = field(owner, 200);
    documentId = field(documentId);
    projectId = editorialProject(projectId);
    const assertCurrent = await this.sources.authorize(documentId, projectId);
    return this.session.step(assertCurrent(), () => this.repository.list(owner, documentId, projectId));
  }
  async cancel(owner: string, id: string): Promise<EditorialJob> {
    owner = field(owner, 200);
    id = field(id);
    const record = await this.repository.get(owner, id),
      ref = record.job.source,
      assertCurrent = await this.sources.authorize(ref.documentId, ref.projectId);
    return await this.session.transaction(() =>
      this.session.step(assertCurrent(), () => this.repository.cancel(owner, id, this.now())),
    );
  }
  async retry(owner: string, id: string, retryId: string): Promise<EditorialJob> {
    owner = field(owner, 200);
    id = field(id);
    retryId = uuid(retryId);
    const { job } = await this.repository.get(owner, id),
      ref = job.source,
      assertCurrent = await this.sources.authorize(ref.documentId, ref.projectId);
    if (await this.repository.retried(owner, id, retryId)) {
      return this.session.step(assertCurrent(), () =>
        this.session.step(this.repository.get(owner, id), ({ job }) => job),
      );
    }
    const model =
      job.profile.runtimeId && this.runtimes
        ? this.runtimes.model(owner, job.profile)
        : this.models.get(job.profile.id);
    if (!model || stableJson(model.profile) !== stableJson(job.profile)) throw new EditorialError("unavailable", 503);
    if (stableJson(await this.sources.current(ref.documentId, ref.projectId)) !== stableJson(ref))
      throw new EditorialError("staleSource", 409);
    return await this.session.transaction(() =>
      this.session.step(assertCurrent(), () => this.repository.retry(owner, id, retryId, this.now())),
    );
  }
}

export class EditorialJobs extends EditorialJobWorkflow<"sync"> {
  constructor(
    repository: EditorialJobStore,
    sources: EditorialSources,
    models: ReadonlyMap<string, EditorialModel>,
    now: () => number = Date.now,
    runtimes?: import("../model/runtime.js").EditorialRuntimePort,
  ) {
    super(repository, new StorageSession("sync", repository, "editorial jobs"), sources, models, now, runtimes);
  }
}
