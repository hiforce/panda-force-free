import type { Database } from "bun:sqlite";
import type { CatalogWrites } from "./catalog-mutations.js";

export function sqliteCatalogWrites(db: Database): CatalogWrites {
  return {
    advanceRevision() {
      db.exec("UPDATE catalog_meta SET revision=revision+1 WHERE id=1");
    },
    conflictingCode(code, id) {
      return !!db.query("SELECT id FROM projects WHERE code=? COLLATE NOCASE AND id<>?").get(code, id);
    },
    insertProject(project) {
      db.query("INSERT INTO projects(id,code,name,description,created_at,updated_at) VALUES (?,?,?,?,?,?)").run(
        project.id,
        project.code,
        project.name,
        project.description,
        project.createdAt,
        project.updatedAt,
      );
    },
    updateProject(project) {
      db.query("UPDATE projects SET code=?,name=?,description=?,updated_at=? WHERE id=?").run(
        project.code,
        project.name,
        project.description,
        project.updatedAt,
        project.id,
      );
    },
    sessions(ids) {
      return db
        .query<{ id: string; projectId: string; name: string; cwd: string }, string[]>(
          `SELECT session_id AS id,project_id AS projectId,name,cwd FROM session_projects WHERE session_id IN (${ids.map(() => "?").join(",")})`,
        )
        .all(...ids);
    },
    writeAssignments(rows) {
      const statement = db.query(
        `INSERT INTO session_projects(session_id,project_id,name,cwd,updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(session_id) DO UPDATE SET name=excluded.name,cwd=excluded.cwd,updated_at=excluded.updated_at`,
      );
      for (const row of rows) statement.run(row.id, row.projectId, row.name, row.cwd, row.updatedAt);
    },
    writeCheckpoints(rows) {
      const statement = db.query(
        "INSERT INTO session_project_checkpoints(session_id,through_bytes,through_seq) VALUES (?,?,?)",
      );
      for (const row of rows) statement.run(row.id, row.throughBytes, row.throughSeq);
    },
    writeSessionLabels(rows) {
      const statement = db.query("UPDATE session_projects SET name=?,cwd=? WHERE session_id=?");
      for (const row of rows) statement.run(row.name, row.cwd, row.id);
    },
    removeSession(id) {
      db.query("DELETE FROM session_projects WHERE session_id=?").run(id);
    },
  };
}
