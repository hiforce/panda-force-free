import { ContentAccessError } from "../content-access/contracts.js";
import type { SQL } from "bun";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID, createHash } from "node:crypto";
import { join } from "node:path";
import type { ProductProject } from "../../shared/data-contracts.js";
import type { ProjectSnapshot, SessionSummary } from "../../shared/engine/types.js";
import { ProjectError, projectFields } from "./catalog-values.js";
import { ProjectCatalogMutations } from "./catalog-mutations.js";
import { mysqlCatalogWrites } from "./mysql-catalog-writes.js";
import type { ProjectRepository } from "./catalog-port.js";
import { mysqlInteger } from "../database/mysql-model.js";
import { consistentMySQLRead } from "../database/consistent-read.js";
import type { BorrowMySQLReader } from "../database/mysql-session.js";
import type { MySQLReader } from "../database/mysql-transaction-session.js";
import type { ProjectWorkspaceBinding } from "./workspaces/repository.js";
import type { ProjectWorkspaceMetadata } from "./workspaces/metadata.js";

import type { ProjectSessionBinding, ProjectSessionMembership } from "../conversation-history/session-membership.js";
type Row = Record<string, unknown>;
export const projectPathHash = (path: string) => createHash("sha256").update(path).digest("hex");
const projectProjection = `SELECT p.id,p.code,p.name,p.description,p.created_at createdAt,p.updated_at updatedAt,w.path,w.state FROM panda_force_projects p LEFT JOIN panda_force_project_workspaces w ON w.projectId=p.id`;
const fileStorageLookup =
  "SELECT project_id FROM panda_force_project_document_storage WHERE project_id=? AND storage='files'";
function projectRow(row: Row): ProductProject {
  return {
    id: String(row.id),
    code: String(row.code),
    name: String(row.name),
    description: String(row.description),
    createdAt: mysqlInteger(row.createdAt),
    updatedAt: mysqlInteger(row.updatedAt),
    ...(row.path === null ? {} : { workspace: { path: String(row.path), state: row.state as "preparing" | "ready" } }),
  };
}

/** Nested metadata operations share one native MySQL transaction; filesystem preparation runs after commit. */
export class MySQLProjectCatalog implements ProjectRepository {
  private readonly context = new AsyncLocalStorage<SQL>();
  private readonly mutations = new ProjectCatalogMutations(
    "async",
    { transaction: (work) => this.atomic(async () => work()) },
    {
      ...mysqlCatalogWrites(() => this.sql),
      revision: () => this.revision(),
      snapshot: () => this.snapshot(),
      project: (id) => this.project(id),
      sessionProject: (id) => this.sessionProject(id),
    },
  );
  private readonly borrowRead: BorrowMySQLReader;
  constructor(
    private readonly pool: SQL,
    options?: { readConnection?: BorrowMySQLReader },
  ) {
    this.borrowRead = options?.readConnection ?? ((read) => read());
  }
  get sql() {
    return this.context.getStore() ?? this.pool;
  }
  get readSql(): MySQLReader {
    return this.context.getStore() ?? this.borrowRead((reader) => reader) ?? this.pool;
  }
  get inTransaction() {
    return !!this.context.getStore();
  }
  private async protect<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ProjectError || error instanceof ContentAccessError) throw error;
      const failure = new ProjectError(503, "projects.errorWorkspaceUnavailable");
      failure.cause = error;
      throw failure;
    }
  }
  async atomic<T>(work: () => Promise<T>): Promise<T> {
    if (this.inTransaction) return work();
    return this.protect(() =>
      this.pool.begin(async (tx) =>
        this.context.run(tx, async () => {
          await tx`INSERT INTO panda_force_catalog_meta(id,revision) VALUES(1,0) ON DUPLICATE KEY UPDATE id=VALUES(id)`;
          return work();
        }),
      ),
    );
  }
  async view<T>(work: () => Promise<T>): Promise<T> {
    if (this.inTransaction) return work();
    return this.protect(() => consistentMySQLRead(this.pool, async (tx) => this.context.run(tx, work)));
  }
  async revision(): Promise<number> {
    const rows = await this.sql`SELECT revision FROM panda_force_catalog_meta WHERE id=1`;
    return rows[0] ? mysqlInteger(rows[0].revision) : 0;
  }
  async project(id: string, reader: MySQLReader = this.readSql): Promise<ProductProject> {
    return this.protect(async () => {
      const rows = await reader.unsafe(projectProjection + " WHERE p.id=?", [id]);
      if (!rows[0]) throw new ProjectError(404, "projects.errorProjectNotFound");
      return projectRow(rows[0]);
    });
  }
  async snapshot(): Promise<ProjectSnapshot> {
    return this.view(async () => ({
      revision: await this.revision(),
      projects: (await this.sql.unsafe(projectProjection + " ORDER BY p.created_at,p.id")).map(projectRow),
      assignments: (
        await this
          .sql`SELECT session_id id,project_id projectId,name,cwd,updated_at updatedAt FROM panda_force_session_projects`
      ).map((r: Row) => ({
        id: String(r.id),
        projectId: String(r.projectId),
        name: String(r.name),
        cwd: String(r.cwd),
        updatedAt: mysqlInteger(r.updatedAt),
      })),
    }));
  }
  async save(input: unknown, revision: unknown) {
    return this.mutations.save(input, revision);
  }
  async sessionProject(id: string, reader: MySQLReader = this.readSql): Promise<string | null> {
    const [row] = await reader.unsafe("SELECT project_id FROM panda_force_session_projects WHERE session_id=?", [id]);
    return row ? String(row.project_id) : null;
  }
  async sessionMembership(id: string, reader: MySQLReader = this.readSql): Promise<ProjectSessionMembership | null> {
    const [row] = await reader.unsafe(
      "SELECT p.project_id,c.through_bytes,c.through_seq FROM panda_force_session_projects p LEFT JOIN panda_force_session_project_checkpoints c USING(session_id) WHERE p.session_id=?",
      [id],
    );
    return row
      ? {
          projectId: String(row.project_id),
          checkpoint:
            row.through_seq === null
              ? null
              : { throughSeq: mysqlInteger(row.through_seq), throughBytes: mysqlInteger(row.through_bytes) },
        }
      : null;
  }
  async bindSession(projectId: string, session: ProjectSessionBinding) {
    return this.mutations.bindSession(projectId, session);
  }
  async assign(projectId: string | null, sessions: readonly ProjectSessionBinding[], revision: unknown) {
    return this.mutations.assign(projectId, sessions, revision);
  }
  async refreshSessions(sessions: readonly SessionSummary[]) {
    return this.mutations.refreshSessions(sessions);
  }
  async forgetSession(id: string, expected?: { projectId: string; revision: number }) {
    return this.mutations.forgetSession(id, expected);
  }
  async files(projectId: string, reader: MySQLReader = this.readSql): Promise<boolean> {
    return (await reader.unsafe(fileStorageLookup, [projectId])).length > 0;
  }
  async bindFiles(projectId: string): Promise<void> {
    await this.project(projectId);
    await this
      .sql`INSERT INTO panda_force_project_document_storage(project_id,storage,created_at) VALUES(${projectId},'files',${Date.now()}) ON DUPLICATE KEY UPDATE project_id=VALUES(project_id)`;
  }
  private async binding(projectId: string): Promise<ProjectWorkspaceBinding | null> {
    const r = (
      await this
        .sql`SELECT projectId,code,root,path,ownerId,state FROM panda_force_project_workspaces WHERE projectId=${projectId}`
    )[0];
    return r
      ? { projectId: r.projectId, code: r.code, root: r.root, path: r.path, ownerId: r.ownerId, state: r.state }
      : null;
  }
  private async reserve(project: ProductProject, root: string): Promise<ProjectWorkspaceBinding> {
    const current = await this.binding(project.id);
    if (current) return current;
    const b: ProjectWorkspaceBinding = {
      projectId: project.id,
      code: project.code,
      root,
      path: join(root, project.code),
      ownerId: randomUUID(),
      state: "preparing",
    };
    await this
      .sql`INSERT INTO panda_force_project_workspaces(projectId,code,root,path,pathHash,ownerId,state) VALUES(${b.projectId},${b.code},${b.root},${b.path},${projectPathHash(b.path)},${b.ownerId},${b.state})`;
    return b;
  }
  readonly workspaceMetadata: ProjectWorkspaceMetadata = {
    get: (id) => this.protect(() => this.binding(id)),
    operation: (id) =>
      this.protect(async () => {
        const r = (
          await this
            .sql`SELECT requestHash,projectId FROM panda_force_project_workspace_creations WHERE operationId=${id}`
        )[0];
        return r ? { requestHash: String(r.requestHash), projectId: String(r.projectId) } : null;
      }),
    ready: (id) =>
      this.atomic(async () => {
        const current = await this.binding(id);
        if (current?.state !== "preparing") return;
        await this.sql`UPDATE panda_force_project_workspaces SET state='ready' WHERE projectId=${id}`;
        await this.sql`UPDATE panda_force_catalog_meta SET revision=revision+1 WHERE id=1`;
      }),
    ensure: (id, root) => this.atomic(async () => this.reserve(await this.project(id), root)),
    create: (input) =>
      this.atomic(async () => {
        const previous = await this.workspaceMetadata.operation(input.operationId);
        if (previous) {
          if (previous.requestHash !== input.requestHash)
            throw new ProjectError(409, "projects.errorWorkspaceRequestChanged");
          const current = await this.binding(previous.projectId);
          if (!current) throw new ProjectError(409, "projects.errorWorkspaceConflict");
          return current;
        }
        const fields = projectFields(input.fields),
          snapshot = await this.save(fields, input.revision);
        const project = snapshot.projects.find((p) => p.code === fields.code);
        if (!project) throw new ProjectError(503, "projects.errorWorkspaceUnavailable");
        const binding = await this.reserve(project, input.root);
        await this
          .sql`INSERT INTO panda_force_project_workspace_creations(operationId,requestHash,projectId) VALUES(${input.operationId},${input.requestHash},${project.id})`;
        if ((await input.reserve?.(project, input.creator, input.members)) !== undefined)
          throw new ProjectError(503, "projects.errorWorkspaceUnavailable");
        return binding;
      }),
  };
  close() {}
}
