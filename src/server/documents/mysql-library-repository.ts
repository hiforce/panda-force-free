import type { MySQLDocumentSession } from "./mysql-session.js";
import type { DocumentSpace } from "../../shared/documents/contracts.js";
import { MySQLSpaceRepository } from "./mysql-space-repository.js";
/** A project owns one Markdown authoring library; publication spaces reference documents without copying them. */
export class MySQLProjectLibraryRepository {
  constructor(
    private db: MySQLDocumentSession,
    private spaces: MySQLSpaceRepository,
  ) {}
  async spaceId(projectId: string): Promise<string | null> {
    const value = await this.db.one<{
      spaceId: string;
    }>("SELECT spaceId FROM panda_force_project_document_libraries WHERE projectId=?", [projectId]);
    return value?.spaceId ?? null;
  }
  async library(projectId: string): Promise<DocumentSpace | null> {
    const id = await this.spaceId(projectId);
    return id === null ? null : await this.spaces.get(id);
  }
  async reconcileTransaction<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const space = await this.spaceId(projectId);
    if (!space) return this.db.transaction(work);
    const attempt = await this.db.spaceTransaction(space, async () => {
      // The first read only chooses a lock. A wide writer may change the mapping before we acquire it.
      if ((await this.spaceId(projectId)) !== space) return null;
      return { result: await work() };
    });
    return attempt === null ? this.db.transaction(work) : attempt.result;
  }
  confirmMissing(spaceId: string) {
    return this.spaces.confirmMissing(spaceId);
  }
  async ensure(projectId: string, locale: string, id: string, sourceRoot: string) {
    return await this.db.transactionWithSavepoint(async () => {
      const existing = await this.library(projectId);
      if (existing) return existing;
      const space = await this.spaces.create(
        {
          projectId,
          code: "__documents__",
          name: "Project documents",
          engine: "markdown",
          theme: "default",
          sourceMode: "managed",
          locale,
        },
        sourceRoot,
        id,
      );
      await this.db.run("INSERT INTO panda_force_project_document_libraries VALUES (?,?)", [projectId, space.id]);
      return space;
    });
  }
}
