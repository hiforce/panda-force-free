import { MemoryConsolidation } from "./consolidation.js";
import { MemoryOrganizationJobs } from "./organization-jobs.js";
import { MemoryOrganizationSource, type CaptureMemoryImage } from "./organization-source.js";
import { MemorySourceChanges } from "./source-changes.js";
import { createProjectTeamMemory } from "./team-origins.js";
import { MemoryConflictJobs } from "./conflict-jobs.js";
import { MemoryEvidenceWriter } from "./evidence-writer.js";
import { ProjectMemoryGraphView, type MemoryGraphViewOptions } from "./graph-view.js";
import { MemoryArchives } from "./archives.js";
import { MemorySourceHistory } from "./source-history.js";
import { MemoryRecallLedger } from "./recall-ledger.js";
import { ProjectMemoryIndexes } from "./indexes.js";
import { MemorySourceAccess, type AuthorizeMemoryConversation } from "./source-access.js";
import { MemoryPolicyStore } from "./policy-store.js";
import { ProjectMemoryRetrieval } from "./retrieval.js";
import { ProjectMemoryEvidence } from "./evidence.js";
import type { ProjectTeamMemory } from "./team.js";
import type { ProjectSessionMembership } from "../conversation-history/session-membership.js";
import type { ProjectMemoryMaterialSearch } from "./material-search.js";
import type { ConversationHistory } from "../conversation-history/ports.js";
import type { RecordStore } from "../storage-records/contracts.js";
import type { ModelReviewPort } from "./model-review.js";
import type { MemorySearchProviders } from "./search-index.js";
import type { MemoryArchiveAuthorize } from "./portability.js";

export class ProjectMemory {
  private readonly evidence: ProjectMemoryEvidence;
  private readonly workers: ProjectMemoryWorkers;
  readonly cleanup: MemoryConsolidation;
  readonly organization: MemoryOrganizationJobs;
  readonly team: ProjectTeamMemory;
  readonly retrieval: ProjectMemoryRetrieval;
  readonly receipts: MemoryRecallLedger;
  readonly archives: MemoryArchives;
  readonly sourceHistory: MemorySourceHistory;
  readonly graphView: ProjectMemoryGraphView;
  readonly writer: MemoryEvidenceWriter;
  readonly sourceChanges: MemorySourceChanges;
  readonly policies: MemoryPolicyStore;
  readonly sources: MemorySourceAccess;
  readonly indexes: ProjectMemoryIndexes;

  constructor(
    private readonly metadata: RecordStore,
    history: ConversationHistory,
    authorize: AuthorizeMemoryConversation,
    pathAllowed: (cwd: string) => boolean = () => true,
    now: () => number = Date.now,
    assignment?: (id: string) => Promise<ProjectSessionMembership | null>,
    models?: ModelReviewPort,
    searchProviders?: MemorySearchProviders,
    materialSearch?: ProjectMemoryMaterialSearch,
    legacyMembership?: (id: string) => Promise<ProjectSessionMembership | null>,
    authorizeProject?: MemoryArchiveAuthorize,
    captureImage?: CaptureMemoryImage,
  ) {
    this.policies = new MemoryPolicyStore(
      metadata,
      (tx, owner, projectId, createOnly) => this.indexes.dirty(tx, owner, projectId, createOnly),
      models?.resolve.bind(models),
    );
    this.sources = new MemorySourceAccess(
      metadata,
      this.policies,
      authorize,
      pathAllowed,
      assignment,
      legacyMembership,
    );
    this.evidence = new ProjectMemoryEvidence(
      metadata,
      (owner, projectId, id, reader) => this.sources.generation(owner, projectId, id, reader),
      (projectId, source) => this.sources.validLegacy(projectId, source),
    );
    this.indexes = new ProjectMemoryIndexes(metadata, this.evidence, now, searchProviders, materialSearch);
    const stopBackfills = new AbortController();
    this.cleanup = new MemoryConsolidation(
      metadata,
      this.evidence,
      this.policies,
      this.indexes,
      now,
      stopBackfills.signal,
      models,
      authorizeProject,
    );
    const conflicts = new MemoryConflictJobs(
      metadata,
      history,
      this.evidence,
      this.sources,
      this.policies,
      this.indexes,
      now,
      stopBackfills.signal,
      models,
      authorizeProject,
    );
    this.team = createProjectTeamMemory(metadata, this.evidence, this.sources);
    this.writer = new MemoryEvidenceWriter(
      metadata,
      this.evidence,
      this.sources,
      this.policies,
      this.indexes,
      now,
      (tx, owner, project, groups, affected) => conflicts.enqueue(tx, owner, project, groups, affected),
    );
    this.sourceChanges = new MemorySourceChanges(
      metadata,
      this.evidence,
      this.sources,
      this.policies,
      this.indexes,
      now,
      !!models,
      (tx, owner, project, groups, affected) => conflicts.enqueue(tx, owner, project, groups, affected),
    );
    this.organization = new MemoryOrganizationJobs(
      metadata,
      history,
      new MemoryOrganizationSource(this.sources, this.policies, models, captureImage),
      this.evidence,
      this.writer,
      this.sourceChanges,
      now,
      stopBackfills.signal,
      models,
    );
    this.workers = new ProjectMemoryWorkers(stopBackfills, this.organization, conflicts, this.indexes);
    this.archives = new MemoryArchives(
      metadata,
      this.evidence,
      materialSearch,
      now,
      (tx, owner, project, entries) => this.writer.refreshClaims(tx, owner, project, entries),
      (tx, owner, project, groups, affected) => conflicts.enqueue(tx, owner, project, groups, affected),
      (tx, owner, project) => this.indexes.dirty(tx, owner, project),
    );
    this.sourceHistory = new MemorySourceHistory(metadata, history, this.sources, this.evidence);
    this.graphView = new ProjectMemoryGraphView(metadata, this.evidence);
    this.receipts = new MemoryRecallLedger(metadata, this.evidence, this.sources, this.team, materialSearch);
    this.retrieval = new ProjectMemoryRetrieval(
      metadata,
      this.evidence,
      this.team,
      (conversation, reader) => this.sources.permittedRecall(conversation, reader),
      now,
      this.indexes.primary,
      this.indexes.associations,
      materialSearch,
    );
  }

  start() {
    this.workers.start();
    this.cleanup.start();
  }

  wake() {
    this.workers.wake();
  }

  close() {
    return Promise.all([this.workers.close(), this.cleanup.close()]).then(() => {});
  }

  catalog(owner: string, projectId: string, history = false) {
    return this.evidence.catalog(owner, projectId, history);
  }

  terrain(owner: string, projectId: string, topic?: string, plate?: string, options?: MemoryGraphViewOptions) {
    void this.workers.conflicts.discover(owner, projectId);
    return this.graphView.read(owner, projectId, topic, plate, options);
  }

  async teamView(owner: string, project: string, canPublish: boolean) {
    return this.metadata.transaction(async (tx) => {
      const view = await this.team.catalog(project, tx, { publisher: owner });
      return { ...view, entries: view.entries.filter(({ state }) => state === "active"), canPublish };
    });
  }

  find(owner: string, project: string, query: string) {
    void this.workers.conflicts.discover(owner, project);
    return this.retrieval.find(owner, project, query);
  }
}

/** Owns the project-memory worker timer and the shared shutdown signal. */
class ProjectMemoryWorkers {
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(
    private readonly stopBackfills: AbortController,
    private readonly organization: MemoryOrganizationJobs,
    readonly conflicts: MemoryConflictJobs,
    private readonly indexes: ProjectMemoryIndexes,
  ) {}

  start() {
    this.timer ??= setInterval(() => this.wake(), 1500);
    this.timer.unref();
    this.conflicts.start();
    this.wake();
  }

  wake() {
    this.indexes.wake();
    this.conflicts.wake();
    this.organization.wake();
  }

  async close() {
    clearInterval(this.timer);
    this.stopBackfills.abort();
    await Promise.all([this.organization.close(), this.conflicts.close(), this.indexes.close()]);
  }
}
