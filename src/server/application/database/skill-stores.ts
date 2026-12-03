import type { SQL } from "bun";
import { MySQLSkillRegistry } from "../../skills/storage/mysql.js";
import { MySQLSkillWorkspaceStore } from "../../skill-workspace/mysql-store.js";

const factories = {
  skills: { module: "skills", create: (sql: SQL) => new MySQLSkillRegistry(sql) },
  skillWorkspace: { module: "skill-workspace", create: (sql: SQL) => new MySQLSkillWorkspaceStore(sql) },
} as const;

export const skillRuntimeBindings = Object.values(factories).map(({ module }) => module);

export function createMySQLSkillStores(sql: SQL) {
  return { skills: factories.skills.create(sql), skillWorkspace: factories.skillWorkspace.create(sql) };
}
