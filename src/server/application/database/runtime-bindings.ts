import { editorialStoreFactory } from "./editorial-stores.js";
import { extensionStoreFactories } from "./extension-stores.js";
import { runtimeStoreFactories } from "./runtime-store-factories.js";
import { skillRuntimeBindings } from "./skill-stores.js";

/** Startup uses these declarations without constructing stores. Schema and migration readiness are independent. */
export const applicationMySQLRuntimeBindings = [
  ...runtimeStoreFactories.identity.modules,
  ...runtimeStoreFactories.projects.modules,
  ...runtimeStoreFactories.access.modules,
  ...runtimeStoreFactories.documents.modules,
  ...editorialStoreFactory.modules,
  ...skillRuntimeBindings,
  ...runtimeStoreFactories.gadgets.modules,
  ...extensionStoreFactories.plugins.modules,
  ...extensionStoreFactories.templates.modules,
  ...extensionStoreFactories.packageSources.modules,
  ...extensionStoreFactories.builds.modules,
  ...runtimeStoreFactories.creation.modules,
  ...extensionStoreFactories.publishing.modules,
  ...runtimeStoreFactories.publication.modules,
  ...runtimeStoreFactories.knowledge.modules,
  ...runtimeStoreFactories.search.modules,
  ...runtimeStoreFactories.cli.modules,
  ...runtimeStoreFactories.settings.modules,
  ...runtimeStoreFactories.bots.modules,
  ...runtimeStoreFactories.harness.modules,
] as const;
