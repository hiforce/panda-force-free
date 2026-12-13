import { harnessCreationCapabilities } from "../harness/creation-capabilities.js";
import { notificationRoutes } from "../notifications/routes.js";
import { remoteConnectionRoutes } from "../remote-terminal/routes.js";
import { applicationRuntimeRoutes } from "../engines/application-tools/runtime-routes.js";
import { creationMediaExecutorRoutes } from "../creation/integration/media-executors/routes.js";
import { contentSourceRoutes } from "../content-sources/routes.js";
import { personalCopyRoute } from "../creative/copy.js";
import { sourceThemeRoutes } from "../plugins/integration/source-theme-routes.js";
import { creativeAssetRoutes } from "../creative/assets/routes.js";
import { projectDocumentPreviewRoutes } from "../documents/preview/routes.js";
import { documentTemplateCreationRoutes } from "../templates/integration/document-creation-routes.js";
import { bridgeRoutes } from "./bridge-routes.js";
import { engineImageRoutes } from "./engine-image-routes.js";
import { workspaceRoutes } from "./workspace-routes.js";
import { accountRoutes } from "./account-routes.js";
import { assetsRoutes } from "../http/assets-routes.js";
import { createRouter } from "../http/router.js";
import type { ApplicationDocuments } from "./documents.js";
import type { ApplicationProjects } from "./projects.js";
import type { createApplicationContent } from "./content.js";
import type { createApplicationExtensions } from "./extensions.js";
import type { createApplicationPublication } from "./publication.js";
import type { ApplicationOwnerResolver } from "./types.js";
import type { Route } from "../http/router.js";

type RouteGroup = { routes: Route[] };

interface RoutesOptions {
  owner: ApplicationOwnerResolver;
  documentOwner: ApplicationOwnerResolver;
  notifications: Parameters<typeof notificationRoutes>[0];
  remote: {
    registry: Parameters<typeof remoteConnectionRoutes>[0];
    sessions: Parameters<typeof remoteConnectionRoutes>[1];
    hostKeys: Parameters<typeof remoteConnectionRoutes>[2];
    projectAccess: NonNullable<Parameters<typeof remoteConnectionRoutes>[4]>;
  };
  conversations: {
    harness: RouteGroup;
    memory: RouteGroup;
    connectors: RouteGroup;
    images: Parameters<typeof engineImageRoutes>[0];
  };
  engines: {
    runtime: Parameters<typeof applicationRuntimeRoutes>[0];
    runtimeOwner: Parameters<typeof applicationRuntimeRoutes>[1];
    media: Parameters<typeof creationMediaExecutorRoutes>[0];
  };
  management: {
    accounts: RouteGroup | null;
    gadgets: RouteGroup;
    database: RouteGroup;
    originals: RouteGroup;
    bots: RouteGroup;
    cli: RouteGroup;
  };
  content: Awaited<ReturnType<typeof createApplicationContent>>;
  extensions: Awaited<ReturnType<typeof createApplicationExtensions>>;
  publication: Awaited<ReturnType<typeof createApplicationPublication>>;
  documents: ApplicationDocuments;
  documentStorage: ApplicationProjects["storage"];
  workspace: Parameters<typeof workspaceRoutes>[0];
  review: Parameters<typeof accountRoutes>[0];
  bridge: Parameters<typeof bridgeRoutes>[0];
  assets: Parameters<typeof assetsRoutes>[0];
}

/** Duplicate path handling depends on this order, including method mismatches. */
export function createApplicationApiDispatch(options: RoutesOptions) {
  const {
    owner,
    documentOwner,
    notifications,
    remote,
    conversations,
    engines,
    management,
    documents,
    documentStorage,
    workspace,
    review,
    bridge,
    assets,
    content: { searchFeature, knowledgeFeature, readOriginalSources, personalContent, creationFeature },
    publication: { publishingFeature, editorialFeature, siteBuildFeature, sitePublicationFeature },
    extensions: {
      templatePreviewFeature,
      pluginFeature,
      skillFeature,
      templateCatalogFeature,
      skillWorkspaceFeature,
      portableTemplateFeature,
      nativeThemeFeature,
      nativeSlidesFeature,
      nativeSampleFeature,
      packageSourceFeature,
    },
  } = options;
  const { contentAccess, fileDocuments, documentFeature, scopedDocuments, requireDocumentProject } = documents;
  return createRouter([
    ...notificationRoutes(notifications, owner),
    ...remoteConnectionRoutes(remote.registry, remote.sessions, remote.hostKeys, owner, remote.projectAccess),
    ...conversations.harness.routes,
    ...conversations.connectors.routes,
    ...conversations.memory.routes,
    ...applicationRuntimeRoutes(
      engines.runtime,
      engines.runtimeOwner,
      creationFeature.creationCapabilities ??
        ((_owner, runtime) =>
          engines.runtime.creationCapabilities
            ? engines.runtime.creationCapabilities(runtime)
            : harnessCreationCapabilities(runtime)),
    ),
    ...creationMediaExecutorRoutes(engines.media, owner),
    ...(management.accounts?.routes ?? []),
    ...management.gadgets.routes,
    ...contentAccess.routes,
    ...management.database.routes,
    ...management.originals.routes,
    ...management.bots.routes,
    ...management.cli.routes,
    ...searchFeature.routes,
    ...knowledgeFeature.routes,
    ...contentSourceRoutes({ owner, originals: readOriginalSources }),
    personalCopyRoute({
      readPersonalDocuments: async (owner) => (await personalContent.forOwner(owner)).documents,
      projects: fileDocuments,
      owner,
    }),
    ...personalContent.routes(),
    ...creationFeature.routes,
    ...templatePreviewFeature.routes,
    ...pluginFeature.routes,
    ...skillFeature.routes,
    ...templateCatalogFeature.routes,
    ...skillWorkspaceFeature.routes(templateCatalogFeature.catalog),
    ...portableTemplateFeature.routes,
    ...nativeThemeFeature.routes,
    ...nativeSlidesFeature.routes,
    ...nativeSampleFeature.routes,
    ...packageSourceFeature.routes,
    ...sourceThemeRoutes(documentFeature.service, owner),
    ...creativeAssetRoutes({
      owner,
      canWrite: async (owner, project) => {
        try {
          await contentAccess.require(owner, project, "contribute");
          return true;
        } catch {
          return false;
        }
      },
      read: async (owner, project) => {
        await contentAccess.require(owner, project, "read");
        return project === "personal" ? personalContent.readCreations(owner) : scopedDocuments(owner, "read").creations;
      },
      write: async (owner, project) => {
        await contentAccess.require(owner, project, "contribute");
        return project === "personal"
          ? (await personalContent.forOwner(owner)).documents.creations
          : scopedDocuments(owner, "contribute").creations;
      },
    }),
    ...projectDocumentPreviewRoutes({
      fileRoutes: fileDocuments.routes,
      fileRoutesFor: (context) => {
        const documents = scopedDocuments(documentOwner(context), context.req.method === "GET" ? "read" : "contribute");
        return [
          ...documents.routes,
          ...documentTemplateCreationRoutes(
            portableTemplateFeature.documents,
            documents.navigation,
            (current) => "local:" + owner(current),
          ),
        ];
      },
      authorizeProject: async (context, project) => {
        const owner = documentOwner(context),
          action = context.req.method === "GET" ? "read" : "contribute";
        if (await documentStorage.files(project)) await contentAccess.require(owner, project, action);
        else await contentAccess.requireLegacy(owner, project, action);
      },
      legacyRoutes: documents.authorizedLegacyRoutes,
      usesFiles: (id) => documentStorage.files(id),
      requireProject: requireDocumentProject,
    }),
    ...publishingFeature.routes,
    ...editorialFeature.routes,
    ...siteBuildFeature.routes,
    ...sitePublicationFeature.routes,
    ...bridgeRoutes(bridge),
    ...engineImageRoutes(conversations.images),
    ...workspaceRoutes(workspace),
    ...accountRoutes(review),
    ...assetsRoutes(assets),
  ]);
}
