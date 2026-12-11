import type { SQL } from "bun";
import { searchConfiguration } from "../../search/integration/config.js";
import { createMySQLSkillStores } from "./skill-stores.js";
import { createMySQLExtensionStores, mySQLExtensionPersistence } from "./extension-stores.js";
import { runtimeStoreFactories } from "./runtime-store-factories.js";

export const createDocumentScopedPublicationPersistence = runtimeStoreFactories.publication.create;

/** Bootstrap owns activation and the pool. This factory never opens a business SQLite ledger or starts a worker. */
export async function createMySQLRuntimeStores(
  sql: SQL,
  options: { stateRoot: string; homeDir: string; env?: NodeJS.ProcessEnv },
) {
  const env = options.env ?? process.env,
    harness = runtimeStoreFactories.harness.create(sql),
    documents = runtimeStoreFactories.documents.create(sql),
    projectCatalog = runtimeStoreFactories.projects.create(sql, {
      readConnection: (read) =>
        harness.readConnection((borrowed) => (borrowed ? read(borrowed) : documents.session.readConnection(read))),
    }),
    search = searchConfiguration(options.stateRoot, env);
  const value = env.PANDA_FORCE_BOT_MAX_PENDING_PER_OWNER,
    maxPendingPerOwner = value === undefined ? 10000 : Number(value);
  if (!Number.isSafeInteger(maxPendingPerOwner) || maxPendingPerOwner < 1000 || maxPendingPerOwner > 1000000)
    throw Error("invalidBotQueueCapacity");
  const extensionStores = createMySQLExtensionStores(sql, {
    documentTransaction: (work) => documents.session.transactionConnection(work),
  });
  return {
    harness,
    ...runtimeStoreFactories.identity.create(sql),
    visibility: runtimeStoreFactories.settings.create(sql, options.homeDir),
    projectCatalog,
    documentStorage: projectCatalog,
    documents,
    access: runtimeStoreFactories.access.create(projectCatalog),
    ...createMySQLSkillStores(sql),
    gadgets: runtimeStoreFactories.gadgets.create(sql),
    cli: runtimeStoreFactories.cli.create(sql),
    ...runtimeStoreFactories.creation.create(sql),
    knowledge: await runtimeStoreFactories.knowledge.create(sql),
    search: await runtimeStoreFactories.search.create(sql, {
      stateRoot: options.stateRoot,
      connections: search.connections,
      knowledge: search.knowledge,
    }),
    extensions: mySQLExtensionPersistence(extensionStores),
    publication: createDocumentScopedPublicationPersistence(sql, documents.session, extensionStores.publishing),
    bots: await runtimeStoreFactories.bots.create(sql, maxPendingPerOwner),
  };
}
export type MySQLRuntimeStores = Awaited<ReturnType<typeof createMySQLRuntimeStores>>;
