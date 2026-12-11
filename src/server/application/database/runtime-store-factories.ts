import { MySQLHarnessMetadata } from "../../harness/storage/mysql.js";
import { MySQLGadgetStore } from "../../gadget/mysql-store.js";
import type { SQL } from "bun";
import type { BorrowMySQLReader } from "../../database/mysql-session.js";
import { MySQLIdentityCredentials } from "../../auth/mysql-credentials.js";
import { MySQLLocalUsers } from "../../auth/users/mysql.js";
import { MySQLSessionRevocations } from "../../auth/mysql-sessions.js";
import { MySQLBotStore } from "../../bots/mysql-store.js";
import { openMySQLCliCredentialStore } from "../../cli/auth/mysql.js";
import { MySQLContentAccessStore } from "../../content-access/storage/mysql.js";
import { createMySQLCreationStorage, personalCreationLedgerNamespace } from "../../creation/storage/mysql.js";
import { createMySQLPublicationPersistence } from "./publication-persistence.js";
import { createMySQLDocumentStorage } from "../../documents/mysql-storage.js";
import { createMySQLKnowledgePersistence } from "../../knowledge/storage/mysql.js";
import { MySQLProjectVisibilityStore } from "../../misc/mysql-project-visibility.js";
import { MySQLProjectCatalog } from "../../projects/mysql-catalog.js";
import { createMySQLSearchPersistence } from "../../search/storage/mysql.js";
import type { MySQLExtensionStores } from "./extension-stores.js";
import { mysqlStoreFactory } from "./store-factory.js";

/** Delivery owns its records and reuses the established document, publishing and delivery lock order. */
function createDocumentScopedPublicationPersistence(
  sql: SQL,
  documents: ReturnType<typeof createMySQLDocumentStorage>["session"],
  publishing: Pick<MySQLExtensionStores["publishing"], "lockConnection" | "withinConnection">,
) {
  return createMySQLPublicationPersistence(sql, Date.now, {
    readConnection: (read) => documents.readConnection(read),
    transactionConnection: (work) =>
      documents.transactionConnection(async (connection) => {
        await publishing.lockConnection(connection);
        return publishing.withinConnection(connection, () => work(connection));
      }),
  });
}

export const runtimeStoreFactories = {
  projects: mysqlStoreFactory(
    ["projects"],
    (sql: SQL, options?: { readConnection?: BorrowMySQLReader }) => new MySQLProjectCatalog(sql, options),
  ),
  identity: mysqlStoreFactory(["identity"], (sql: SQL) => ({
    credentials: new MySQLIdentityCredentials(sql),
    users: new MySQLLocalUsers(sql),
    revocations: new MySQLSessionRevocations(sql),
  })),
  harness: mysqlStoreFactory(["harness"], (sql: SQL) => new MySQLHarnessMetadata(sql)),
  gadgets: mysqlStoreFactory(["gadgets"], (sql: SQL) => new MySQLGadgetStore(sql)),
  settings: mysqlStoreFactory(
    ["settings"],
    (sql: SQL, homeDir: string) => new MySQLProjectVisibilityStore(sql, homeDir),
  ),
  cli: mysqlStoreFactory(["cli-auth"], openMySQLCliCredentialStore),
  access: mysqlStoreFactory(["content-access"], (catalog: MySQLProjectCatalog) => new MySQLContentAccessStore(catalog)),
  creation: mysqlStoreFactory(["creation"], (sql: SQL) => ({
    creation: createMySQLCreationStorage(sql, "application"),
    personalCreation: (owner: string) => createMySQLCreationStorage(sql, personalCreationLedgerNamespace(owner)),
  })),
  documents: mysqlStoreFactory(["documents"], createMySQLDocumentStorage),
  publication: mysqlStoreFactory(["connections", "delivery"], createDocumentScopedPublicationPersistence),
  knowledge: mysqlStoreFactory(["knowledge"], createMySQLKnowledgePersistence),
  search: mysqlStoreFactory(["search", "search-embeddings"], createMySQLSearchPersistence),
  bots: mysqlStoreFactory(["bots"], (sql: SQL, maxPendingPerOwner: number) =>
    MySQLBotStore.open(sql, { maxPendingPerOwner }),
  ),
};
