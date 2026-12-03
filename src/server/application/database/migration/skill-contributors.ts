import { openSkillDatabase } from "../../../skills/storage/database.js";
import { migrateSkillsSnapshot, skillMigrationTables } from "../../../skills/storage/migrate.js";
import { migrateSkillWorkspaceSnapshot, skillWorkspaceMigrationTables } from "../../../skill-workspace/migrate.js";
import { SkillWorkspaceStore } from "../../../skill-workspace/store.js";
import { sqliteMigrationContributor } from "./contributor.js";

export const skillMigrationContributors = [
  sqliteMigrationContributor({
    source: "skills",
    override: "skills",
    path: ["data", "skills.sqlite"],
    initialize: (path) => openSkillDatabase(path).close(),
    tables: skillMigrationTables,
    copy: migrateSkillsSnapshot,
  }),
  sqliteMigrationContributor({
    source: "skill-workspace",
    override: "skillWorkspace",
    path: ["data", "skill-workspace.sqlite"],
    initialize: (path) => new SkillWorkspaceStore(path).close(),
    tables: skillWorkspaceMigrationTables,
    copy: migrateSkillWorkspaceSnapshot,
  }),
] as const;
