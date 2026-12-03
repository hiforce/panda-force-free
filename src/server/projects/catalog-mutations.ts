import { randomUUID } from "node:crypto";
import type { ProductProject } from "../../shared/data-contracts.js";
import { validSessionReference } from "../../shared/engine/session-reference.js";
import type { ProjectAssignment, ProjectSnapshot, SessionSummary } from "../../shared/engine/types.js";
import {
  StorageSession,
  type StorageMode,
  type StorageTransaction,
  type StorageValue,
} from "../../shared/storage/session.js";
import type { ProjectSessionBinding, ProjectSessionCheckpoint } from "../conversation-history/session-membership.js";
import { ProjectError, projectFields } from "./catalog-values.js";

type SessionLabels = Pick<ProjectAssignment, "name" | "cwd">;
type SessionLabelsPatch = Pick<ProjectAssignment, "id"> & Partial<SessionLabels>;
type CatalogSession = Pick<ProjectAssignment, "id" | "projectId" | "name" | "cwd">;
type CheckpointEntry = ProjectSessionCheckpoint & { id: string };
type ProjectWrite = Required<Pick<ProductProject, "id" | "code" | "name" | "description" | "createdAt" | "updatedAt">>;

export interface CatalogWrites {
  advanceRevision(): StorageValue<void>;
  conflictingCode(code: string, id: string): StorageValue<boolean>;
  insertProject(value: ProjectWrite): StorageValue<void>;
  updateProject(value: ProjectWrite): StorageValue<void>;
  sessions(ids: readonly string[]): StorageValue<CatalogSession[]>;
  writeAssignments(rows: readonly ProjectAssignment[]): StorageValue<void>;
  writeCheckpoints(rows: readonly CheckpointEntry[]): StorageValue<void>;
  writeSessionLabels(rows: readonly (SessionLabels & { id: string })[]): StorageValue<void>;
  removeSession(id: string): StorageValue<void>;
}

interface CatalogMutationRecords extends CatalogWrites {
  revision(): StorageValue<number>;
  snapshot(): StorageValue<ProjectSnapshot>;
  project(id: string): StorageValue<ProductProject>;
  sessionProject(id: string): StorageValue<string | null>;
}

function projectInput(input: unknown) {
  const fields = projectFields(input);
  const requested = (input as { id?: unknown }).id;
  if (requested === undefined) return { id: randomUUID(), updating: false, fields };
  if (typeof requested !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(requested))
    throw new ProjectError(400, "projects.errorInvalidProjectDetails");
  return { id: requested, updating: true, fields };
}

function sessionSelection(sessions: readonly ProjectSessionBinding[]) {
  if (!Array.isArray(sessions) || sessions.length < 1 || sessions.length > 100)
    throw new ProjectError(400, "projects.errorSelectBetween1And100Sessions");
  const seen = new Set<string>();
  for (const session of sessions) {
    if (!validSessionReference(session?.id) || seen.has(session.id))
      throw new ProjectError(400, "projects.errorInvalidSessionSelection");
    seen.add(session.id);
  }
  return [...seen];
}

function assignmentRows(projectId: string, sessions: readonly ProjectSessionBinding[]): ProjectAssignment[] {
  return sessions.map((session) => ({
    id: session.id,
    projectId,
    name: String(session.name || session.preview || "").slice(0, 500),
    cwd: String(session.cwd || "").slice(0, 4096),
    updatedAt: Number.isFinite(session.updatedAt) ? Math.floor(session.updatedAt ?? 0) : 0,
  }));
}

function refreshPatches(sessions: readonly SessionSummary[]) {
  const patches = new Map<string, SessionLabelsPatch>();
  for (const session of sessions || []) {
    if (typeof session?.id !== "string" || !session.id) continue;
    const name = session.name || session.preview;
    const patch = patches.get(session.id) ?? { id: session.id };
    if (name) patch.name = String(name).slice(0, 500);
    if (typeof session.cwd === "string") patch.cwd = session.cwd.slice(0, 4096);
    if (patch.name !== undefined || patch.cwd !== undefined) patches.set(session.id, patch);
  }
  return [...patches.values()];
}

function changedLabels(recorded: CatalogSession[], patches: readonly SessionLabelsPatch[]) {
  const byId = new Map(patches.map((patch) => [patch.id, patch]));
  return recorded.flatMap((row) => {
    const patch = byId.get(row.id);
    const name = patch?.name ?? row.name;
    const cwd = patch?.cwd ?? row.cwd;
    return name === row.name && cwd === row.cwd ? [] : [{ id: row.id, name, cwd }];
  });
}

/** Project changes share validation, revision checks and the native write transaction across stores. */
export class ProjectCatalogMutations<M extends StorageMode> {
  private readonly session: StorageSession<M>;

  constructor(
    mode: M,
    transaction: StorageTransaction<M>,
    private readonly records: CatalogMutationRecords,
  ) {
    this.session = new StorageSession(mode, transaction, "project catalog");
  }

  private checkRevision(expected: unknown) {
    return this.session.step(this.records.revision(), (current) => {
      if (!Number.isSafeInteger(expected) || current !== expected)
        throw new ProjectError(
          409,
          "projects.errorProjectsChangedInAnotherWindowReviewTheLatestInformationAndTryAgain",
        );
    });
  }

  private changed() {
    return this.session.step(this.records.advanceRevision(), () => this.records.snapshot());
  }

  private mutate(revision: unknown, write: () => StorageValue<void>) {
    return this.session.transaction(() =>
      this.session.step(this.checkRevision(revision), () => this.session.step(write(), () => this.changed())),
    );
  }

  save(input: unknown, revision: unknown) {
    const { id, updating, fields } = projectInput(input);
    return this.mutate(revision, () =>
      this.session.step(updating ? this.records.project(id) : undefined, (previous) => {
        if (previous?.workspace && previous.code !== fields.code)
          throw new ProjectError(409, "projects.errorWorkspaceCodeImmutable");
        return this.session.step(this.records.conflictingCode(fields.code, id), (duplicate) => {
          if (duplicate) throw new ProjectError(409, "projects.errorAProjectWithThisCodeAlreadyExists");
          const now = Date.now();
          const value = { id, ...fields, createdAt: previous?.createdAt ?? now, updatedAt: now };
          return updating ? this.records.updateProject(value) : this.records.insertProject(value);
        });
      }),
    );
  }

  bindSession(projectId: string, session: ProjectSessionBinding) {
    return this.session.transaction(() =>
      this.session.step(this.records.sessionProject(session.id), (current) =>
        current === projectId
          ? this.records.snapshot()
          : this.session.step(this.records.revision(), (revision) => this.assign(projectId, [session], revision)),
      ),
    );
  }

  assign(projectId: string | null, sessions: readonly ProjectSessionBinding[], revision: unknown) {
    const ids = sessionSelection(sessions);
    return this.mutate(revision, () =>
      this.session.step(projectId === null ? undefined : this.records.project(projectId), () =>
        this.session.step(this.records.sessions(ids), (recorded) =>
          this.writeAssignments(projectId, sessions, recorded),
        ),
      ),
    );
  }

  private writeAssignments(
    projectId: string | null,
    sessions: readonly ProjectSessionBinding[],
    recorded: CatalogSession[],
  ) {
    if (recorded.some((session) => session.projectId !== projectId))
      throw new ProjectError(409, "projects.sessionProjectLocked");
    if (projectId === null) return;
    const bound = new Set(recorded.map(({ id }) => id));
    const checkpoints = sessions.flatMap(({ id, checkpoint }) =>
      checkpoint && !bound.has(id)
        ? [{ id, throughBytes: checkpoint.throughBytes, throughSeq: checkpoint.throughSeq }]
        : [],
    );
    return this.session.step(this.records.writeAssignments(assignmentRows(projectId, sessions)), () =>
      checkpoints.length ? this.records.writeCheckpoints(checkpoints) : undefined,
    );
  }

  refreshSessions(sessions: readonly SessionSummary[]) {
    const patches = refreshPatches(sessions);
    if (!patches.length) return this.session.run(() => null);
    const batches = Array.from({ length: Math.ceil(patches.length / 128) }, (_, index) =>
      patches.slice(index * 128, (index + 1) * 128),
    );
    return this.session.transaction(() => {
      let changed = false;
      const written = this.session.sequence(batches, (batch) =>
        this.session.step(this.records.sessions(batch.map(({ id }) => id)), (recorded) => {
          const updates = changedLabels(recorded, batch);
          if (!updates.length) return;
          changed = true;
          return this.records.writeSessionLabels(updates);
        }),
      );
      return this.session.step(written, () => (changed ? this.changed() : null));
    });
  }

  forgetSession(id: string, expected?: { projectId: string; revision: number }) {
    return this.session.transaction(() =>
      this.session.step(this.records.sessionProject(id), (projectId) => {
        if (expected && projectId !== expected.projectId) throw new ProjectError(404, "projects.errorProjectNotFound");
        if (!projectId) return null;
        return this.session.step(expected ? this.checkRevision(expected.revision) : undefined, () =>
          this.session.step(this.records.removeSession(id), () => this.changed()),
        );
      }),
    );
  }
}
