import { Database } from "bun:sqlite";
import { validSessionReference } from "../../shared/engine/session-reference.js";
import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { errorPayload } from "../i18n/error-payload.js";
import { migrateProjectWorkspaces, workspaceSummaries, workspaceSummary } from "./workspaces/repository.js";

export class ProjectError extends Error {
  constructor(status, messageId) {
    const payload = errorPayload(messageId);
    super(payload.error);
    this.messageId = messageId;
    this.status = status;
  }
}

export function projectFields(input) {
  if (!input || typeof input !== "object") throw new ProjectError(400, "projects.errorInvalidProjectDetails");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const code = typeof input.code === "string" ? input.code.trim().toLowerCase() : "";
  const description = input.description == null ? "" : input.description;
  if (!name || name.length > 100) throw new ProjectError(400, "projects.errorProjectNameMustContain1100Characters");
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(code))
    throw new ProjectError(400, "projects.errorProjectCodeMustContain264LettersNumbersHyphensOrUnderscores");
  if (typeof description !== "string" || description.length > 2000)
    throw new ProjectError(400, "projects.errorProjectDescriptionMustBe2000CharactersOrFewer");
  return { name, code, description: description.trim() };
}

/**
 * PandaForce metadata only: this store never owns native history or working folders.
 * Revision checks and writes share an immediate SQLite transaction, so competing
 * processes cannot silently overwrite a newer project assignment.
 */
export class ProjectCatalog {
  constructor(path) {
    this.path = path;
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
  }
  revision() {
    return this.db.query("SELECT revision FROM catalog_meta WHERE id=1").get().revision;
  }
  project(id) {
    const result = this.db
      .query(
        "SELECT id, code, name, description, created_at AS createdAt, updated_at AS updatedAt FROM projects WHERE id=?",
      )
      .get(id);
    if (!result) throw new ProjectError(404, "projects.errorProjectNotFound");
    const workspace = workspaceSummary(this.db, id);
    return workspace ? { ...result, workspace } : result;
  }
  snapshot() {
    return this.db.transaction(() => {
      const workspaces = workspaceSummaries(this.db);
      return {
        revision: this.revision(),
        projects: this.db
          .query(
            "SELECT id, code, name, description, created_at AS createdAt, updated_at AS updatedAt FROM projects ORDER BY created_at, id",
          )
          .all()
          .map((project) => {
            const workspace = workspaces.get(project.id);
            return workspace ? { ...project, workspace } : project;
          }),
        assignments: this.db
          .query(
            "SELECT session_id AS id, project_id AS projectId, name, cwd, updated_at AS updatedAt FROM session_projects",
          )
          .all(),
      };
    })();
  }
  /** @template T @param {() => T} work @returns {T} */
  atomic(work) {
    return this.db.transaction(work).immediate();
  }
  mutate(revision, callback) {
    return this.db
      .transaction(() => {
        if (!Number.isSafeInteger(revision) || revision !== this.revision())
          throw new ProjectError(
            409,
            "projects.errorProjectsChangedInAnotherWindowReviewTheLatestInformationAndTryAgain",
          );
        callback();
        this.db.exec("UPDATE catalog_meta SET revision=revision+1 WHERE id=1");
        return this.snapshot();
      })
      .immediate();
  }
  save(input, revision) {
    const fields = projectFields(input);
    const id = input.id || randomUUID();
    return this.mutate(revision, () => {
      if (input.id) {
        const current = this.project(input.id);
        if (current.workspace && current.code !== fields.code)
          throw new ProjectError(409, "projects.errorWorkspaceCodeImmutable");
      }
      const duplicate = this.db
        .query("SELECT id FROM projects WHERE code=? COLLATE NOCASE AND id<>?")
        .get(fields.code, id);
      if (duplicate) throw new ProjectError(409, "projects.errorAProjectWithThisCodeAlreadyExists");
      const now = Date.now();
      this.db
        .query(
          `INSERT INTO projects VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET code=excluded.code,name=excluded.name,description=excluded.description,updated_at=excluded.updated_at`,
        )
        .run(id, fields.code, fields.name, fields.description, now, now);
    });
  }
  /** @param {string} id @returns {string | null} */
  sessionProject(id) {
    return (
      this.db.query("SELECT project_id AS projectId FROM session_projects WHERE session_id=?").get(id)?.projectId ??
      null
    );
  }
  /** @param {string} id @returns {import("./session-membership.js").ProjectSessionMembership | null} */
  sessionMembership(id) {
    const row = this.db
      .query(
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
  /** @param {string} projectId @param {import("./session-membership.js").ProjectSessionBinding} session */
  bindSession(projectId, session) {
    return this.atomic(() => {
      if (this.sessionProject(session.id) === projectId) return this.snapshot();
      return this.assign(projectId, [session], this.revision());
    });
  }
  assign(projectId, sessions, revision) {
    if (!Array.isArray(sessions) || sessions.length < 1 || sessions.length > 100)
      throw new ProjectError(400, "projects.errorSelectBetween1And100Sessions");
    const seen = new Set();
    for (const session of sessions) {
      if (!validSessionReference(session?.id) || seen.has(session.id))
        throw new ProjectError(400, "projects.errorInvalidSessionSelection");
      seen.add(session.id);
    }
    return this.mutate(revision, () => {
      if (projectId !== null) this.project(projectId);
      const firstBindings = new Map();
      for (const session of sessions) {
        const current = this.sessionProject(session.id);
        if (current && current !== projectId) throw new ProjectError(409, "projects.sessionProjectLocked");
        if (!current && session.checkpoint) firstBindings.set(session.id, session.checkpoint);
      }
      if (projectId === null) return;
      for (const session of sessions) {
        this.db
          .query(
            `INSERT INTO session_projects VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(session_id) DO UPDATE SET name=excluded.name,cwd=excluded.cwd,updated_at=excluded.updated_at`,
          )
          .run(
            session.id,
            projectId,
            String(session.name || session.preview || "").slice(0, 500),
            String(session.cwd || "").slice(0, 4096),
            Number.isFinite(session.updatedAt) ? Math.floor(session.updatedAt) : 0,
          );
      }
      for (const [id, { throughBytes, throughSeq }] of firstBindings)
        this.db.query("INSERT INTO session_project_checkpoints VALUES (?,?,?)").run(id, throughBytes, throughSeq);
    });
  }
  refreshSessions(sessions) {
    const changes = [];
    for (const session of sessions || []) {
      if (!session?.id) continue;
      const current = this.db.query("SELECT name,cwd FROM session_projects WHERE session_id=?").get(session.id);
      if (!current) continue;
      const name = String(session.name || session.preview || current.name).slice(0, 500);
      const cwd = typeof session.cwd === "string" ? session.cwd.slice(0, 4096) : current.cwd;
      if (name !== current.name || cwd !== current.cwd) changes.push({ id: session.id, name, cwd });
    }
    if (!changes.length) return null;
    return this.db
      .transaction(() => {
        for (const s of changes)
          this.db.query("UPDATE session_projects SET name=?,cwd=? WHERE session_id=?").run(s.name, s.cwd, s.id);
        this.db.exec("UPDATE catalog_meta SET revision=revision+1 WHERE id=1");
        return this.snapshot();
      })
      .immediate();
  }
  /** @param {string} id @param {{projectId: string, revision: number}=} expected */
  forgetSession(id, expected) {
    if (expected) {
      const current = this.sessionProject(id);
      if (current !== expected.projectId) throw new ProjectError(404, "projects.errorProjectNotFound");
      return this.mutate(expected.revision, () => {
        this.db.query("DELETE FROM session_projects WHERE session_id=?").run(id);
      });
    }
    if (!this.db.query("SELECT 1 FROM session_projects WHERE session_id=?").get(id)) return null;
    return this.db
      .transaction(() => {
        this.db.query("DELETE FROM session_projects WHERE session_id=?").run(id);
        this.db.exec("UPDATE catalog_meta SET revision=revision+1 WHERE id=1");
        return this.snapshot();
      })
      .immediate();
  }
  close() {
    this.db.close();
  }
}
