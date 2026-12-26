import { recover } from "../../shared/operation-diagnostics.js";
import type { ProjectMemberOptions } from "../../shared/content-access.js";
import type { ProductProject } from "../../shared/data-contracts.js";
import type { DataView } from "../../shared/data-view.js";
import type { DirectoryPage, SessionPage } from "../../shared/engine/session-discovery.js";
import type { ProjectAssignment, ProjectSnapshot, SessionSummary } from "../../shared/engine/types.js";
import { isMessageId } from "../../shared/i18n/message-id.js";
import { isRecord } from "../../shared/records.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import type { ApplicationState } from "../contracts/state.js";
import { hasJsonErrorStatus, HttpJsonError, requestJson } from "../core/http-json.js";
import { errorText, getBrowserI18n } from "../i18n/index.js";
import { createSessionDirectoryIndex } from "./session-directory-index.js";

type Workspace = NonNullable<ProductProject["workspace"]>;
type ProjectRequestOptions = Parameters<typeof requestJson>[1];
const catalogPath = "/api/projects";
const MAX_CATALOG_READS = 3;
const CATALOG_READ_TIMEOUT_MS = 15_000;

function isSnapshot(value: unknown): value is ProjectSnapshot {
  return (
    isRecord(value) &&
    value.reloadRequired !== true &&
    Number.isSafeInteger(value.revision) &&
    Array.isArray(value.projects) &&
    value.projects.every(
      (project) =>
        isRecord(project) &&
        typeof project.id === "string" &&
        typeof project.name === "string" &&
        typeof project.code === "string",
    ) &&
    Array.isArray(value.assignments) &&
    value.assignments.every(
      (assignment) =>
        isRecord(assignment) && typeof assignment.id === "string" && typeof assignment.projectId === "string",
    )
  );
}

function isWorkspaceSnapshot(value: unknown): value is ProjectSnapshot & { workspace: Workspace } {
  return (
    isRecord(value) &&
    isSnapshot(value) &&
    isRecord(value.workspace) &&
    typeof value.workspace.path === "string" &&
    Boolean(value.workspace.path.trim()) &&
    (value.workspace.state === "ready" || value.workspace.state === "preparing")
  );
}

function projectRequestError(error: HttpJsonError) {
  const payload = isRecord(error.payload) ? error.payload : {};
  const messageId = isMessageId(payload.messageId) ? payload.messageId : undefined;
  const messageArgs = isRecord(payload.messageArgs) ? payload.messageArgs : undefined;
  return Object.assign(error, {
    message: errorText(error.payload, getBrowserI18n().t, "errors.couldNotUpdateProject"),
    messageId,
    messageArgs,
  });
}

async function requestProject<T>(path: string, options?: ProjectRequestOptions): Promise<T> {
  try {
    return await requestJson<T>(path, { cache: "no-store", ...options });
  } catch (error) {
    throw error instanceof HttpJsonError ? projectRequestError(error) : error;
  }
}

export function createProjectCatalog({
  state,
  onChange = () => {},
}: {
  state: DataView<Pick<ApplicationState, "threads">>;
  onChange?: () => void;
}): BusinessProjects {
  let snapshot: ProjectSnapshot = { revision: -1, projects: [], assignments: [] };
  let loading: Promise<void> | null = null;
  let projects = new Map<string, ProductProject>();
  let assignments = new Map<string, ProjectAssignment>();
  const pendingAssignments = new Map<string, string>();
  const assignmentReads = new Map<
    string,
    { message: NonNullable<ReturnType<BusinessProjects["sessionProject"]>["projectReadMessage"]> }
  >();
  const removedHistorySessions = new Set<string>();
  const historySummaries = new Map<string, SessionSummary>();
  let invalidation = 0,
    loaded = -1,
    expires = 0;

  function refresh() {
    invalidation++;
    directoryIndex.invalidate();
    return load();
  }

  function apply(value: unknown) {
    if (isRecord(value) && value.reloadRequired === true && Number.isSafeInteger(value.revision)) {
      void refresh().catch(recover("projects/catalog"));
      return;
    }
    if (!isSnapshot(value) || value.revision < snapshot.revision) return;
    if (value.revision !== snapshot.revision) directoryIndex.invalidate();
    snapshot = value;
    projects = new Map(value.projects.map((project) => [project.id, project]));
    assignments = new Map(value.assignments.map((session) => [session.id, session]));
    onChange();
  }

  async function loadCurrentSnapshot() {
    const signal = AbortSignal.timeout(CATALOG_READ_TIMEOUT_MS);
    try {
      // A membership event can change visibility without advancing the catalog revision.
      for (let attempt = 0; attempt < MAX_CATALOG_READS && !signal.aborted; attempt++) {
        const requested = invalidation;
        let value: ProjectSnapshot;
        try {
          value = await requestProject<ProjectSnapshot>(catalogPath, { signal, validate: isSnapshot });
        } catch (error) {
          if (signal.aborted) break;
          if (requested === invalidation) throw error;
          continue;
        }
        if (signal.aborted) break;
        if (requested !== invalidation) continue;
        if (value.revision >= snapshot.revision) assignmentReads.clear();
        apply(value);
        if (requested === invalidation) {
          loaded = requested;
          expires = Date.now() + 2000;
          return;
        }
      }
      const messageId = "errors.couldNotLoadProjects";
      throw Object.assign(new Error(getBrowserI18n().t(messageId)), { messageId });
    } finally {
      loading = null;
    }
  }

  function load() {
    if (loaded === invalidation && Date.now() < expires) return Promise.resolve();
    return (loading ??= loadCurrentSnapshot());
  }

  function projectForSession(id: string) {
    const binding = assignments.get(id);
    return binding ? projects.get(binding.projectId) : undefined;
  }

  function confirmAssignment(id: string) {
    pendingAssignments.delete(id);
    if (assignmentReads.get(id)?.message === "common.loadingProjects") return;
    const read: NonNullable<ReturnType<typeof assignmentReads.get>> = { message: "common.loadingProjects" };
    assignmentReads.set(id, read);
    onChange();
    function settle() {
      if (assignmentReads.get(id) !== read) return;
      read.message = "errors.couldNotLoadProjects";
      onChange();
    }
    void refresh().then(settle, settle);
  }

  async function read<T>(path: string, options?: ProjectRequestOptions): Promise<T> {
    try {
      return await requestProject<T>(path, options);
    } catch (error) {
      // Refresh the revision for the next explicit attempt without masking this failure.
      if (hasJsonErrorStatus(error, 409)) await refresh().catch(recover("projects/catalog"));
      throw error;
    }
  }

  function beginSnapshotWrite() {
    const requested = invalidation;
    return (value: ProjectSnapshot) => {
      if (requested === invalidation) apply(value);
      else void refresh().catch(recover("projects/catalog"));
    };
  }

  function sessions(): DataView<SessionSummary>[] {
    const merged = new Map(state.threads.map((session) => [session.id, session]));
    for (const session of assignments.values()) {
      const current = merged.get(session.id);
      if (!current) merged.set(session.id, { ...session, status: { type: "idle" } });
      else if (!current.name?.trim() && session.name?.trim())
        merged.set(session.id, { ...current, name: session.name });
    }
    return [...merged.values()];
  }

  function list() {
    const grouped = new Map(
      [...projects].map(([id, project]) => [id, { ...project, threads: [] as DataView<SessionSummary>[] }] as const),
    );
    for (const session of sessions()) {
      const binding = assignments.get(session.id);
      if (binding) grouped.get(binding.projectId)?.threads.push(session);
    }
    return [...grouped.values()];
  }

  async function mutate(path: string, body: Record<string, unknown>, method = "POST") {
    if (snapshot.revision < 0) await load();
    const applyCommitted = beginSnapshotWrite();
    const data = await read<ProjectSnapshot>(path, {
      method,
      body: { revision: snapshot.revision, ...body },
      validate: isSnapshot,
    });
    applyCommitted(data);
    return data;
  }

  function directories(cursor = "", signal?: AbortSignal) {
    return read<DirectoryPage>(catalogPath + "/directories?" + new URLSearchParams({ cursor }), { signal });
  }
  const directoryIndex = createSessionDirectoryIndex({ directories });

  function assign(projectId: string | null, sessionIds: readonly string[], revision?: number) {
    return mutate(catalogPath + "/assign", { projectId, sessionIds, ...(revision !== undefined ? { revision } : {}) });
  }

  return {
    directoryIndex,
    apply,
    load,
    refresh,
    sessions,
    projects: list,
    get: (id) => projects.get(id),
    projectForSession,
    sessionProject(id) {
      const project = projectForSession(id);
      return project
        ? { project: { id: project.id, name: project.name, code: project.code } }
        : { project: null, projectReadMessage: assignmentReads.get(id)?.message };
    },
    assignment: (id) => assignments.get(id),
    confirmAssignment,
    get ready() {
      return snapshot.revision >= 0;
    },
    async workspace(projectId) {
      const applyPrepared = beginSnapshotWrite();
      const result = await read<ProjectSnapshot & { workspace: Workspace }>(catalogPath + "/workspace", {
        method: "POST",
        body: { projectId },
        validate: isWorkspaceSnapshot,
      });
      applyPrepared(result);
      return result.workspace;
    },
    get revision() {
      return snapshot.revision;
    },
    async save(fields) {
      const result = await mutate(catalogPath, fields, fields.id ? "PATCH" : "POST");
      const project = result.projects.find((item) =>
        fields.id ? item.id === fields.id : item.code === fields.code?.trim().toLowerCase(),
      );
      if (!project) throw projectRequestError(new HttpJsonError(200, null, "invalidResponse"));
      return project;
    },
    projectMembers: (projectId) =>
      read<ProjectMemberOptions>(
        catalogPath + "/members" + (projectId ? "?" + new URLSearchParams({ project: projectId }) : ""),
      ),
    async saveProjectMembers(projectId, revision, members, ownerId) {
      const result = await read<ProjectMemberOptions>(
        catalogPath + "/members?" + new URLSearchParams({ project: projectId }),
        {
          method: "PUT",
          body: { revision, members, ...(ownerId ? { ownerId } : {}) },
        },
      );
      void refresh().catch(recover("projects/catalog"));
      return result;
    },
    assign,
    async history({ search = "", cursor = "", directory } = {}) {
      const result = await read<SessionPage>(
        catalogPath +
          "/history?" +
          new URLSearchParams({ search, cursor, ...(directory === undefined ? {} : { directory }) }),
      );
      const sessions = result.sessions.filter((session) => !removedHistorySessions.has(session.id));
      for (const session of sessions) historySummaries.set(session.id, session);
      return { ...result, sessions };
    },
    directories,
    pendingAssignments,
    discardHistorySession(id) {
      removedHistorySessions.add(id);
      historySummaries.delete(id);
      assignmentReads.delete(id);
      directoryIndex.invalidate();
    },
    get historyRevision() {
      return removedHistorySessions.size;
    },
    wasHistorySessionRemoved: (id) => removedHistorySessions.has(id),
    sessionForMenu: (id) => sessions().find((session) => session.id === id) || historySummaries.get(id),
    async finishAssignment(thread) {
      const id = pendingAssignments.get(thread.id);
      if (id === undefined) return;
      if (assignments.get(thread.id)?.projectId !== id) {
        try {
          await assign(id, [thread.id]);
        } catch (error) {
          if (assignments.get(thread.id)?.projectId !== id) throw error;
        }
      }
      pendingAssignments.delete(thread.id);
    },
  };
}
