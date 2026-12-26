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

export interface ProjectMemoryOptions {
  metadata: RecordStore;
  history: ConversationHistory;
  authorize: AuthorizeMemoryConversation;
  pathAllowed?: (cwd: string) => boolean;
  now?: () => number;
  assignment?: (id: string) => Promise<ProjectSessionMembership | null>;
  models?: ModelReviewPort;
  searchProviders?: MemorySearchProviders;
  materialSearch?: ProjectMemoryMaterialSearch;
  legacyMembership?: (id: string) => Promise<ProjectSessionMembership | null>;
  authorizeProject?: MemoryArchiveAuthorize;
  captureImage?: CaptureMemoryImage;
}
export type ProjectMemory = ReturnType<typeof createProjectMemory>;
export function createProjectMemory(options: ProjectMemoryOptions) {
  const {
    metadata,
    history,
    authorize,
    pathAllowed = () => true,
    now = Date.now,
    assignment,
    models,
    searchProviders,
    materialSearch,
    legacyMembership,
    authorizeProject,
    captureImage,
  } = options;
  const policies = new MemoryPolicyStore(
    metadata,
    (tx, owner, projectId, createOnly) => indexes.dirty(tx, owner, projectId, createOnly),
    models?.resolve.bind(models),
  );
  const sources = new MemorySourceAccess(metadata, policies, authorize, pathAllowed, assignment, legacyMembership);
  const evidence = new ProjectMemoryEvidence(
    metadata,
    (owner, projectId, id, reader) => sources.generation(owner, projectId, id, reader),
    (projectId, source) => sources.validLegacy(projectId, source),
  );
  const indexes: ProjectMemoryIndexes = new ProjectMemoryIndexes(
    metadata,
    evidence,
    now,
    searchProviders,
    materialSearch,
  );
  const stopBackfills = new AbortController();
  const cleanup = new MemoryConsolidation(
    metadata,
    evidence,
    policies,
    indexes,
    now,
    stopBackfills.signal,
    models,
    authorizeProject,
  );
  const conflicts = new MemoryConflictJobs(
    metadata,
    history,
    evidence,
    sources,
    policies,
    indexes,
    now,
    stopBackfills.signal,
    models,
    authorizeProject,
  );
  const team = createProjectTeamMemory(metadata, evidence, sources);
  const enqueue = conflicts.enqueue.bind(conflicts);
  const writer = new MemoryEvidenceWriter(metadata, evidence, sources, policies, indexes, now, enqueue);
  const sourceChanges = new MemorySourceChanges(metadata, evidence, sources, policies, indexes, now, !!models, enqueue);
  const organization = new MemoryOrganizationJobs(
    metadata,
    history,
    new MemoryOrganizationSource(sources, policies, models, captureImage),
    evidence,
    writer,
    sourceChanges,
    now,
    stopBackfills.signal,
    models,
  );
  const workers = new ProjectMemoryWorkers(stopBackfills, organization, conflicts, indexes);
  const archives = new MemoryArchives(
    metadata,
    evidence,
    materialSearch,
    now,
    (tx, owner, project, entries) => writer.refreshClaims(tx, owner, project, entries),
    enqueue,
    (tx, owner, project) => indexes.dirty(tx, owner, project),
  );
  const sourceHistory = new MemorySourceHistory(metadata, history, sources, evidence);
  const graphView = new ProjectMemoryGraphView(metadata, evidence);
  const receipts = new MemoryRecallLedger(metadata, evidence, sources, team, materialSearch);
  const retrieval = createRetrieval(metadata, evidence, team, sources, now, indexes, materialSearch);
  return {
    cleanup,
    organization,
    team,
    retrieval,
    receipts,
    archives,
    sourceHistory,
    graphView,
    writer,
    sourceChanges,
    policies,
    sources,
    indexes,
    start() {
      workers.start();
      cleanup.start();
    },

    wake() {
      workers.wake();
    },

    close() {
      return Promise.all([workers.close(), cleanup.close()]).then(() => {});
    },

    catalog(owner: string, projectId: string, history = false) {
      return graphView.catalog(owner, projectId, history);
    },

    terrain(owner: string, projectId: string, topic?: string, plate?: string, options?: MemoryGraphViewOptions) {
      return graphView.read(owner, projectId, topic, plate, options);
    },

    async teamView(owner: string, project: string, canPublish: boolean) {
      return teamView(metadata, team, owner, project, canPublish);
    },

    find(owner: string, project: string, query: string) {
      return retrieval.find(owner, project, query);
    },
  } as const;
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

function createRetrieval(
  metadata: RecordStore,
  evidence: ProjectMemoryEvidence,
  team: ProjectTeamMemory,
  sources: MemorySourceAccess,
  now: () => number,
  indexes: ProjectMemoryIndexes,
  materialSearch?: ProjectMemoryMaterialSearch,
) {
  return new ProjectMemoryRetrieval(
    metadata,
    evidence,
    team,
    (conversation, reader) => sources.permittedRecall(conversation, reader),
    now,
    indexes.primary,
    indexes.associations,
    materialSearch,
  );
}

function teamView(metadata: RecordStore, team: ProjectTeamMemory, owner: string, project: string, canPublish: boolean) {
  return metadata.transaction(async (tx) => {
    const view = await team.catalog(project, tx, { publisher: owner });
    return { ...view, entries: view.entries.filter(({ state }) => state === "active"), canPublish };
  });
}
