import { openKnowledgeDatabase } from "../../../knowledge/storage/database.js";
import { knowledgeMigrationTables, migrateKnowledgeSnapshot } from "../../../knowledge/storage/mysql-migration.js";
import { openSearchDatabase } from "../../../search/storage/database.js";
import { searchMigrationTables, migrateSearchSnapshot } from "../../../search/storage/mysql-migration.js";
import { openEmbeddingDatabase } from "../../../search/embeddings/database.js";
import { embeddingMigrationTables, migrateEmbeddingSnapshot } from "../../../search/embeddings/mysql-migration.js";
import { sqliteMigrationContributor } from "./contributor.js";

export const searchMigrationContributors = [
  sqliteMigrationContributor({
    source: "knowledge",
    override: "knowledge",
    path: ["data", "knowledge.sqlite"],
    initialize: (path) => openKnowledgeDatabase(path).close(),
    tables: knowledgeMigrationTables,
    copy: migrateKnowledgeSnapshot,
  }),
  sqliteMigrationContributor({
    source: "search",
    override: "search",
    path: ["data", "search.sqlite"],
    initialize: (path) => openSearchDatabase(path).close(),
    tables: searchMigrationTables,
    copy: migrateSearchSnapshot,
  }),
  sqliteMigrationContributor({
    source: "embeddings",
    override: "embeddings",
    path: ["data", "embeddings.sqlite"],
    initialize: (path) => openEmbeddingDatabase(path).close(),
    unitId: "search-embeddings",
    module: "search-embeddings",
    tables: embeddingMigrationTables,
    copy: migrateEmbeddingSnapshot,
  }),
] as const;
