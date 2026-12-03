import type { SQL } from "bun";
import type { CatalogWrites } from "./catalog-mutations.js";

export function mysqlCatalogWrites(connection: () => SQL): CatalogWrites {
  return {
    async advanceRevision() {
      await connection()`UPDATE panda_force_catalog_meta SET revision=revision+1 WHERE id=1`;
    },
    async conflictingCode(code, id) {
      return (await connection()`SELECT id FROM panda_force_projects WHERE code=${code} AND id<>${id}`).length > 0;
    },
    async insertProject({ id, code, name, description, createdAt, updatedAt }) {
      await connection()`
        INSERT INTO panda_force_projects(id,code,name,description,created_at,updated_at)
        VALUES(${id},${code},${name},${description},${createdAt},${updatedAt})`;
    },
    async updateProject({ id, code, name, description, updatedAt }) {
      await connection()`
        UPDATE panda_force_projects SET code=${code},name=${name},description=${description},updated_at=${updatedAt}
        WHERE id=${id}`;
    },
    async sessions(ids) {
      return connection().unsafe<{ id: string; projectId: string; name: string; cwd: string }[]>(
        `SELECT session_id AS id,project_id AS projectId,name,cwd
         FROM panda_force_session_projects WHERE session_id IN (${ids.map(() => "?").join(",")})`,
        [...ids],
      );
    },
    async writeAssignments(rows) {
      await connection().unsafe(
        `INSERT INTO panda_force_session_projects(session_id,project_id,name,cwd,updated_at)
         VALUES ${rows.map(() => "(?,?,?,?,?)").join(",")}
         ON DUPLICATE KEY UPDATE name=VALUES(name),cwd=VALUES(cwd),updated_at=VALUES(updated_at)`,
        rows.flatMap(({ id, projectId, name, cwd, updatedAt }) => [id, projectId, name, cwd, updatedAt]),
      );
    },
    async writeCheckpoints(rows) {
      await connection().unsafe(
        `INSERT INTO panda_force_session_project_checkpoints(session_id,through_bytes,through_seq)
         VALUES ${rows.map(() => "(?,?,?)").join(",")}`,
        rows.flatMap(({ id, throughBytes, throughSeq }) => [id, throughBytes, throughSeq]),
      );
    },
    async writeSessionLabels(rows) {
      const cases = rows.map(() => "WHEN ? THEN ?").join(" ");
      await connection().unsafe(
        `UPDATE panda_force_session_projects SET name=CASE session_id ${cases} ELSE name END,
         cwd=CASE session_id ${cases} ELSE cwd END WHERE session_id IN (${rows.map(() => "?").join(",")})`,
        [
          ...rows.flatMap(({ id, name }) => [id, name]),
          ...rows.flatMap(({ id, cwd }) => [id, cwd]),
          ...rows.map(({ id }) => id),
        ],
      );
    },
    async removeSession(id) {
      const sql = connection();
      await sql`DELETE FROM panda_force_session_project_checkpoints WHERE session_id=${id}`;
      await sql`DELETE FROM panda_force_session_projects WHERE session_id=${id}`;
    },
  };
}
