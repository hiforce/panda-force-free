import { mysqlHarnessModule } from "../../database/modules/harness.js";
import { mysqlGadgetModule } from "../../database/modules/gadgets.js";
import { DatabaseRegistry, type DatabaseModule } from "../../database/registry.js";
import { mysqlBotModule } from "../../database/modules/bots.js";
import { mysqlDataMigrationModule } from "../../database/modules/migrations.js";
import { mysqlCliAuthModule } from "../../database/modules/cli-auth.js";
import { mysqlSkillWorkspaceModule } from "../../database/modules/skill-workspace.js";
import { mysqlProjectsModule } from "../../database/modules/projects.js";
import { mysqlSkillsModule } from "../../database/modules/skills.js";
import { mysqlContentAccessModule } from "../../database/modules/content-access.js";
import { mysqlIdentityModule } from "../../database/modules/identity.js";
import { mysqlSettingsModule } from "../../database/modules/settings.js";
import { mysqlDocumentsModule } from "../../database/modules/documents.js";
import { mysqlEditorialModule } from "../../database/modules/editorial.js";
import { mysqlCreationModule } from "../../database/modules/creation.js";
import { mysqlKnowledgeModule } from "../../database/modules/knowledge.js";
import { mysqlSearchModule } from "../../database/modules/search.js";
import { mysqlSearchEmbeddingsModule } from "../../database/modules/search-embeddings.js";
import { mysqlPluginsModule } from "../../database/modules/plugins.js";
import { mysqlTemplatesModule } from "../../database/modules/templates.js";
import { mysqlPackageSourcesModule } from "../../database/modules/package-sources.js";
import { mysqlBuildsModule } from "../../database/modules/builds.js";
import { mysqlPublishingModule } from "../../database/modules/publishing.js";
import { mysqlConnectionsModule } from "../../database/modules/connections.js";
import { mysqlDeliveryModule } from "../../database/modules/delivery.js";

/** Every application-owned persistence domain must explicitly register both its schema and backend. */
export const applicationDatabaseModules = [
  "identity",
  "projects",
  "content-access",
  "documents",
  "editorial",
  "skills",
  "skill-workspace",
  "gadgets",
  "plugins",
  "templates",
  "package-sources",
  "builds",
  "creation",
  "publishing",
  "connections",
  "delivery",
  "knowledge",
  "search",
  "search-embeddings",
  "cli-auth",
  "settings",
  "bots",
  "harness",
] as const;
/** Engine history and goals remain read-only engine state; application-owned links are registered under projects and bots. */
export const externalPersistenceOwners = [
  {
    owner: "installed-engine",
    domains: ["conversations", "goals"],
    access: "read-only",
    applicationReferenceModules: ["projects", "bots"],
  },
] as const;
export function createApplicationDatabaseRegistry(implementations: readonly DatabaseModule[] = []) {
  const known = new Map<string, DatabaseModule>([
    [mysqlBotModule.id, mysqlBotModule],
    [mysqlHarnessModule.id, mysqlHarnessModule],
    [mysqlDataMigrationModule.id, mysqlDataMigrationModule],
    [mysqlCliAuthModule.id, mysqlCliAuthModule],
    [mysqlSkillWorkspaceModule.id, mysqlSkillWorkspaceModule],
    [mysqlGadgetModule.id, mysqlGadgetModule],
    [mysqlProjectsModule.id, mysqlProjectsModule],
    [mysqlSkillsModule.id, mysqlSkillsModule],
    [mysqlContentAccessModule.id, mysqlContentAccessModule],
    [mysqlIdentityModule.id, mysqlIdentityModule],
    [mysqlSettingsModule.id, mysqlSettingsModule],
    ...[
      mysqlDocumentsModule,
      mysqlEditorialModule,
      mysqlCreationModule,
      mysqlKnowledgeModule,
      mysqlSearchModule,
      mysqlSearchEmbeddingsModule,
      mysqlPluginsModule,
      mysqlTemplatesModule,
      mysqlPackageSourcesModule,
      mysqlBuildsModule,
      mysqlPublishingModule,
      mysqlConnectionsModule,
      mysqlDeliveryModule,
    ].map((module) => [module.id, module] as [string, DatabaseModule]),
  ]);
  for (const module of implementations) {
    if (
      !applicationDatabaseModules.includes(module.id as (typeof applicationDatabaseModules)[number]) &&
      module.id !== "data-migrations"
    )
      throw new Error("unregisteredApplicationDatabaseModule");
    known.set(module.id, module);
  }
  const registry = new DatabaseRegistry().register(known.get("data-migrations")!);
  for (const id of applicationDatabaseModules)
    registry.register(
      known.get(id) ?? {
        id,
        dependencies: [],
        migrations: {},
        inspect: async () => [{ module: id, object: "backend", code: "migrationIncomplete" }],
      },
    );
  return registry;
}
