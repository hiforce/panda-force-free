import { CreativeAssetPurges } from "../creative/assets/purge.js";
import { sharedWorkspaceAllowed } from "../auth/users/access.js";
import { publicationOwner } from "../connections/integration/identity.js";
import { ProjectVisibilityStore } from "../misc/project-visibility.js";
import { createOriginalStorageFeature } from "../object-storage/feature.js";
import { installedStorageTypes } from "../plugins/storage-types.js";
import { ProjectDirectoryPolicy } from "../projects/directory-policy.js";
import { createApplicationDocuments } from "./documents.js";
import { createApplicationExtensions } from "./extensions.js";
import type { ApplicationPlatform } from "./platform.js";
import { createApplicationProjects } from "./projects.js";
import type { ApplicationConfig } from "./types.js";

export async function createApplicationWorkspace(
  config: ApplicationConfig,
  { auth: { authState, resolveOwner }, stores, database }: ApplicationPlatform,
  sharedCodex: boolean,
  changed: (project: string, owner?: string) => void,
) {
  const visibility = stores?.visibility ?? new ProjectVisibilityStore(config.projectVisibilityPath, config.homeDir);
  const projects = createApplicationProjects(config, database.sql, stores);
  const directoryPolicy = new ProjectDirectoryPolicy(config.projectWorkspaceRoot, config.allowExternalDirectories);
  const extensions = await createApplicationExtensions(config, stores, resolveOwner);
  const storageAdministrators = new Set(
    (process.env.PANDA_FORCE_STORAGE_ADMINISTRATORS ?? "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean),
  );
  const passwordConfigured = () => config.authMode !== "none" && authState.browserPasswordConfigured();
  const hostOwner = () => (authState.administrator ? publicationOwner(authState, {}) : null);
  const storage = createOriginalStorageFeature({
    stateRoot: config.stateRoot,
    privateParent: process.env.PANDA_FORCE_ORIGINAL_STORAGE_PARENT,
    providers: installedStorageTypes(),
    authenticationConfigured: passwordConfigured,
    administrator: (context) =>
      sharedWorkspaceAllowed(context.req) &&
      (!!authState.administrator || storageAdministrators.has(publicationOwner(authState, context))),
  });
  const purges = new CreativeAssetPurges(storage.objects, [config.documentContentRoot]);
  const originalStorage = {
    ...storage,
    purges,
    start: () => purges.start(),
    close: () => purges.close(),
  };
  const documents = await createApplicationDocuments(
    config,
    projects,
    extensions,
    resolveOwner,
    sharedCodex,
    hostOwner,
    changed,
    originalStorage,
  );
  return {
    visibility,
    projects,
    directoryPolicy,
    extensions,
    originalStorage,
    documents,
    hostOwner,
    passwordConfigured,
  };
}

export type ApplicationWorkspace = Awaited<ReturnType<typeof createApplicationWorkspace>>;
