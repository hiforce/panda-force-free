import { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { SiteBuildRepository } from "../../../builds/repository.js";
import { siteBuildsMigrationTables, migrateSiteBuildsSnapshot } from "../../../builds/migrate.js";
import { publishingMigrationTables, migratePublishingSnapshot } from "../../../publishing/migrate.js";
import { VariantRepository } from "../../../publishing/variant-repository.js";
import { ConnectionRepository } from "../../../connections/repository.js";
import { CredentialRepository } from "../../../connections/credentials/repository.js";
import { SocialAccountRepository } from "../../../connections/accounts/repository.js";
import { OAuthAttempts } from "../../../connections/oauth/attempts.js";
import { connectionMigrationTables, migrateConnectionSnapshot } from "../../../connections/storage/mysql-migration.js";
import { initializePublicationSchema } from "../../../delivery/storage/schema.js";
import { deliveryMigrationTables, migrateDeliverySnapshot } from "../../../delivery/storage/mysql-migration.js";
import { prepareDeliverySnapshot } from "../../../delivery/storage/normalize-snapshot.js";
import { ProjectCatalog } from "../../../projects/catalog.js";
import { ProjectDocumentStorage } from "../../../projects/document-storage.js";
import { projectMySQLModels } from "../../../database/modules/projects.js";
import { migrateProjectsSnapshot } from "../../../projects/migrate.js";
import { ContentAccessStore } from "../../../content-access/storage/grants.js";
import { contentAccessMySQLModels } from "../../../database/modules/content-access.js";
import { migrateContentAccessSnapshot } from "../../../content-access/storage/migrate.js";
import { openDocumentDatabase } from "../../../documents/database.js";
import { migrateDocumentNavigation } from "../../../documents/navigation/schema.js";
import { documentSQLiteMappings, importDocumentsSQLite } from "../../../documents/mysql-import.js";
import {
  documentOwnershipSQLiteMappings,
  importDocumentOwnershipSQLite,
} from "../../../documents/ownership/mysql-migration.js";
import { migrateEditorial } from "../../../editorial/schema.js";
import { editorialSQLiteMappings, importEditorialSQLite } from "../../../editorial/mysql-import.js";
import type { ApplicationMigrationUnit } from "./coordinator.js";
import { migrationTargets as targets } from "./contributor.js";
import type { FrozenMigrationCapture, LegacySQLiteSource } from "./frozen-capture.js";
import type { LegacySourceBinding } from "./source-paths.js";

function projectsSQLite(path: string) {
  const catalog = new ProjectCatalog(path);
  try {
    new ProjectDocumentStorage(catalog.db);
    new ContentAccessStore(catalog.db);
  } finally {
    catalog.close();
  }
}
function documentsSQLite(path: string) {
  const db = openDocumentDatabase(path);
  try {
    migrateDocumentNavigation(db);
    migrateEditorial(db);
    new SiteBuildRepository(db);
    new VariantRepository(db);
  } finally {
    db.close();
  }
}
function publicationSQLite(path: string) {
  const db = new Database(path, { create: true, strict: true });
  try {
    db.exec("PRAGMA foreign_keys=ON;PRAGMA journal_mode=WAL;PRAGMA busy_timeout=3000");
    new ConnectionRepository(db);
    new CredentialRepository(db);
    new SocialAccountRepository(db);
    new OAuthAttempts(db);
    initializePublicationSchema(db);
  } finally {
    db.close();
  }
}
export function documentMigration(stateRoot: string, bind: LegacySourceBinding) {
  const projects = bind("projects", join(stateRoot, "data", "projects.sqlite"));
  const documents = bind("documents", join(stateRoot, "data", "documents.sqlite"));
  const publication = bind("publication", documents.path);
  const sharedPublication = publication.path === documents.path;
  const publicationSource = sharedPublication ? "documents" : "publication";
  const sources: LegacySQLiteSource[] = [
    { id: "projects", ...projects, initialize: projectsSQLite },
    {
      id: "documents",
      ...documents,
      initialize: sharedPublication
        ? async (path) => {
            await documentsSQLite(path);
            publicationSQLite(path);
          }
        : documentsSQLite,
    },
  ];
  if (!sharedPublication) sources.push({ id: "publication", ...publication, initialize: publicationSQLite });
  const catalog: ApplicationMigrationUnit[] = [
    {
      id: "projects",
      module: "projects",
      source: "projects",
      targetTables: projectMySQLModels.map(({ name }) => name),
      copy: migrateProjectsSnapshot,
    },
    {
      id: "content-access",
      module: "content-access",
      source: "projects",
      targetTables: contentAccessMySQLModels.map(({ name }) => name),
      copy: migrateContentAccessSnapshot,
    },
    {
      id: "documents",
      module: "documents",
      source: "documents",
      targetTables: targets(documentSQLiteMappings),
      copy: (options) => importDocumentsSQLite({ ...options, ownershipWillFollow: true }),
    },
    {
      id: "document-ownership",
      module: "documents",
      source: "documents",
      targetTables: targets(documentOwnershipSQLiteMappings),
      copy: importDocumentOwnershipSQLite,
    },
    {
      id: "editorial",
      module: "editorial",
      source: "documents",
      targetTables: targets(editorialSQLiteMappings),
      copy: importEditorialSQLite,
    },
  ];
  const siteBuilds: ApplicationMigrationUnit = {
    id: "site-builds",
    module: "builds",
    source: "documents",
    targetTables: targets(siteBuildsMigrationTables),
    copy: migrateSiteBuildsSnapshot,
  };
  const publishing: ApplicationMigrationUnit[] = [
    {
      id: "publishing",
      module: "publishing",
      source: "documents",
      targetTables: targets(publishingMigrationTables),
      copy: migratePublishingSnapshot,
    },
    {
      id: "connections",
      module: "connections",
      source: publicationSource,
      targetTables: targets(connectionMigrationTables),
      copy: migrateConnectionSnapshot,
    },
    {
      id: "delivery",
      module: "delivery",
      source: publicationSource,
      targetTables: targets(deliveryMigrationTables),
      copy: (copy) =>
        migrateDeliverySnapshot({ ...copy, normalizedDirectory: join(dirname(copy.snapshotPath), "delivery-chunks") }),
    },
  ];
  async function prepareDelivery(capture: FrozenMigrationCapture) {
    const publication = capture.requireSource(publicationSource);
    // Keep an explicit raw publication binding even when both units share one file.
    if (sharedPublication) capture.alias("documents-raw", "publication-raw");
    const delivery = await prepareDeliverySnapshot({
      snapshotPath: publication.snapshotPath,
      directory: join(capture.directory, "delivery-chunks"),
    });
    await capture.derived("delivery-chunks", delivery.snapshotPath);
  }
  return { sources, catalog, siteBuilds, publishing, prepareDelivery };
}
