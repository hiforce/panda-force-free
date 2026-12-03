import type { ProductProject } from "../../shared/data-contracts.js";
import type { ProjectAssignment, ProjectSnapshot, SessionSummary } from "../../shared/engine/types.js";
import type {
  ProjectSessionBinding,
  ProjectSessionCheckpoint,
  ProjectSessionMembership,
} from "../conversation-history/session-membership.js";
import type { ProjectRepository } from "./catalog-port.js";
import { Database } from "bun:sqlite";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { ProjectError } from "./catalog-values.js";
import { ProjectCatalogMutations } from "./catalog-mutations.js";
import { sqliteCatalogWrites } from "./sqlite-catalog-writes.js";
import { migrateProjectWorkspaces, workspaceSummaries, workspaceSummary } from "./workspaces/repository.js";

export { ProjectError, projectFields } from "./catalog-values.js";

/**
 * PandaForce metadata only: this store never owns native history or working folders.
 * Revision checks and writes share an immediate SQLite transaction, so competing
 * processes cannot silently overwrite a newer project assignment.
 */
type MembershipRow = { projectId: string } & (ProjectSessionCheckpoint | { throughBytes: null; throughSeq: null });

export class ProjectCatalog implements ProjectRepository {
  readonly db: Database;
  private readonly mutations: ProjectCatalogMutations<"sync">;

  constructor(readonly path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new Database(path, { create: true, strict: true });
    if (path !== ":memory:") chmodSync(path, 0o600);
    this.db.exec(`
      PRAGMA busy_timeout = 3000;
      PRAGMA foreign_keys = ON;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS catalog_meta (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL);
      INSERT OR IGNORE INTO catalog_meta VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY, code TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
        description TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS session_projects (
        session_id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id),
        name TEXT NOT NULL, cwd TEXT NOT NULL, updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS session_projects_by_project ON session_projects(project_id);
      CREATE TABLE IF NOT EXISTS session_project_checkpoints (
        session_id TEXT PRIMARY KEY REFERENCES session_projects(session_id) ON DELETE CASCADE,
        through_bytes INTEGER NOT NULL, through_seq INTEGER NOT NULL
      );
    `);
    migrateProjectWorkspaces(this.db);
    this.mutations = new ProjectCatalogMutations(
      "sync",
      { transaction: (work) => this.atomic(work) },
      {
        ...sqliteCatalogWrites(this.db),
        revision: () => this.revision(),
        snapshot: () => this.snapshot(),
        project: (id) => this.project(id),
        sessionProject: (id) => this.sessionProject(id),
      },
    );
  }
  revision() {
    const row = this.db.query<{ revision: number }, []>("SELECT revision FROM catalog_meta WHERE id=1").get();
    if (!row) throw new Error("Missing project catalog revision");
    return row.revision;
  }
  project(id: string): ProductProject {
    const result = this.db
      .query<ProductProject, [string]>(
        "SELECT id, code, name, description, created_at AS createdAt, updated_at AS updatedAt FROM projects WHERE id=?",
      )
      .get(id);
    if (!result) throw new ProjectError(404, "projects.errorProjectNotFound");
    const workspace = workspaceSummary(this.db, id);
    return workspace ? { ...result, workspace } : result;
  }
  snapshot(): ProjectSnapshot {
    return this.db.transaction(() => {
      const workspaces = workspaceSummaries(this.db);
      return {
        revision: this.revision(),
        projects: this.db
          .query<ProductProject, []>(
            "SELECT id, code, name, description, created_at AS createdAt, updated_at AS updatedAt FROM projects ORDER BY created_at, id",
          )
          .all()
          .map((project) => {
            const workspace = workspaces.get(project.id);
            return workspace ? { ...project, workspace } : project;
          }),
        assignments: this.db
          .query<ProjectAssignment, []>(
            "SELECT session_id AS id, project_id AS projectId, name, cwd, updated_at AS updatedAt FROM session_projects",
          )
          .all(),
      };
    })();
  }
  atomic<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }
  save(input: unknown, revision: unknown) {
    return this.mutations.save(input, revision);
  }
  sessionProject(id: string): string | null {
    return (
      this.db
        .query<{ projectId: string }, [string]>(
          "SELECT project_id AS projectId FROM session_projects WHERE session_id=?",
        )
        .get(id)?.projectId ?? null
    );
  }
  sessionMembership(id: string): ProjectSessionMembership | null {
    const row = this.db
      .query<MembershipRow, [string]>(
        `SELECT p.project_id AS projectId,c.through_bytes AS throughBytes,c.through_seq AS throughSeq
         FROM session_projects p LEFT JOIN session_project_checkpoints c USING(session_id) WHERE p.session_id=?`,
      )
      .get(id);
    return row
      ? {
          projectId: row.projectId,
          checkpoint: row.throughSeq === null ? null : { throughSeq: row.throughSeq, throughBytes: row.throughBytes },
        }
      : null;
  }
  bindSession(projectId: string, session: ProjectSessionBinding) {
    return this.mutations.bindSession(projectId, session);
  }
  assign(projectId: string | null, sessions: readonly ProjectSessionBinding[], revision: unknown) {
    return this.mutations.assign(projectId, sessions, revision);
  }
  refreshSessions(sessions: readonly SessionSummary[]) {
    return this.mutations.refreshSessions(sessions);
  }
  forgetSession(id: string, expected?: { projectId: string; revision: number }) {
    return this.mutations.forgetSession(id, expected);
  }
  close() {
    this.db.close();
  }
}
