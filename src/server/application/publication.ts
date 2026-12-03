import { trustedBuildThemeCodec } from "../../shared/build-theme-integration/trusted.js";
import { mapMetadata } from "../../shared/async-value.js";
import { mysqlPublicationSources } from "../delivery/integration/mysql-sources.js";
import { mysqlSocialSources } from "../delivery/integration/mysql-social-sources.js";
import { routeMySQLSocialSources } from "../delivery/integration/mysql-social-source-routing.js";
import { join } from "node:path";
import { createMySQLSitePublicationFeature } from "../delivery/integration/mysql-feature.js";
import { fileSocialSources } from "../delivery/integration/file-social-sources.js";
import { routeSocialSources } from "../delivery/integration/social-source-routing.js";
import { PublicationVariantFiles } from "../publishing/variant-files.js";
import { routePublicationSources } from "../publishing/integration/source-routing.js";
import { filePublicationSources } from "../publishing/integration/file-document-source.js";
import { nativeBuildThemes } from "../templates/integration/native-build-themes.js";
import { createPublishingFeature } from "../publishing/integration/feature.js";
import { VariantRepository } from "../publishing/variant-repository.js";
import { createSiteBuildFeature } from "../builds/integration/feature.js";
import { SiteBuildRepository } from "../builds/repository.js";
import { SiteBuildArtifacts } from "../builds/artifacts.js";
import { FileResourceBuildInputs } from "../builds/resource-inputs.js";
import { HttpSiteExecutor } from "../builds/adapters/http-executor.js";
import { documentBuildSources } from "../builds/integration/document-sources.js";
import { projectDocumentBuildSources } from "../builds/integration/project-document-sources.js";
import { routeProjectBuildSources } from "../builds/integration/source-routing.js";
import { createSitePublicationFeature } from "../delivery/integration/feature.js";
import { PublicationRepository } from "../delivery/repository.js";
import { WorkflowRepository } from "../delivery/storage/workflows.js";
import { socialSources } from "../delivery/integration/social-sources.js";
import { publicationSources } from "../delivery/integration/sources.js";
import { documentPublicationSources } from "../publishing/integration/document-source.js";
import { documentProjectGuard } from "../documents/integration/project-guards.js";
import type { ApplicationConfig, ApplicationStores, ApplicationOwnerResolver } from "./types.js";
import type { ApplicationProjects } from "./projects.js";
import type { ApplicationDocuments } from "./documents.js";
import type { createApplicationExtensions } from "./extensions.js";
import { createApplicationEditorial } from "./editorial.js";
import { createApplicationMySQLConnections, createApplicationSQLiteConnections } from "./publication-connections.js";
/** Keep synchronous SQLite and asynchronous MySQL editorial/variant transactions explicit. */
export async function createApplicationPublication(
  config: ApplicationConfig,
  projects: ApplicationProjects,
  documents: ApplicationDocuments,
  plugins: Awaited<ReturnType<typeof createApplicationExtensions>>,
  resolveOwner: ApplicationOwnerResolver,
  runtimePort?: () => import("../engines/application-tools/runtime-port.js").ApplicationRuntimePort,
) {
  const { backend, documentFeature, fileDocuments, requireDocumentProject, requireFileDocumentProject } = documents;
  const { pluginFeature, nativeThemeFeature, packageSourceFeature } = plugins;
  const runtimeStores: ApplicationStores | null = projects.driver === "mysql" ? projects.stores : null;
  const publicationDocuments = routePublicationSources(
    documentPublicationSources(documentFeature.service, documentFeature.assets),
    filePublicationSources({
      queries: fileDocuments.queries,
      assets: fileDocuments.assets,
      requireProject: requireFileDocumentProject,
    }),
  );
  const editorialFeature = createApplicationEditorial(config, projects, documents, runtimePort);
  const buildStorage =
    backend.driver === "sqlite"
      ? { jobs: new SiteBuildRepository(backend.feature.persistence) }
      : runtimeStores?.extensions.siteBuilds;
  if (!buildStorage) throw new Error("siteBuildStorageRequired");
  const siteBuildFeature = createSiteBuildFeature({
    ...buildStorage,
    artifacts: new SiteBuildArtifacts(join(config.stateRoot, "data", "site-builds")),
    executor:
      config.buildExecutorUrl && config.buildExecutorTokenFile
        ? new HttpSiteExecutor(config.buildExecutorUrl, config.buildExecutorTokenFile)
        : null,
    nativeThemes: nativeBuildThemes(nativeThemeFeature.service),
    resourceInputs: new FileResourceBuildInputs(
      join(config.stateRoot, "data", "site-build-inputs"),
      packageSourceFeature.ingestion.runtime,
    ),
    owner: resolveOwner,
    sources: routeProjectBuildSources(
      documentBuildSources({
        service: documentFeature.service,
        assets: documentFeature.assets,
        snapshots: documentFeature.snapshots,
        captureTheme: pluginFeature.captureTheme,
        normalizeTrusted: trustedBuildThemeCodec.normalize,
        profiles: documentFeature.profiles,
      }),
      projectDocumentBuildSources({
        spaces: fileDocuments.spaces,
        snapshots: fileDocuments.snapshots,
        profiles: fileDocuments.profiles,
        assets: fileDocuments.assets,
        themes: pluginFeature.themes,
        captureTheme: pluginFeature.captureTheme,
        normalizeTrusted: trustedBuildThemeCodec.normalize,
      }),
    ),
    authorizeInput: pluginFeature.authorizeBuild,
  });

  if (backend.driver === "mysql") {
    if (!runtimeStores) throw new Error("Document persistence selection is inconsistent");
    const publishingFeature = createPublishingFeature(
      runtimeStores.extensions.publishing,
      publicationDocuments.sources,
      publicationDocuments.assets,
      pluginFeature.templates,
      new PublicationVariantFiles(join(config.stateRoot, "publication-variants")),
    );
    const nativeSourceRoots = async () => [
      config.documentContentRoot,
      config.documentAssetRoot,
      ...(
        await runtimeStores.documents.session.all<{ sourceRoot: string }>(
          "SELECT sourceRoot FROM panda_force_document_spaces",
        )
      ).map((space) => space.sourceRoot),
    ];

    const sitePublicationFeature = createMySQLSitePublicationFeature({
      store: runtimeStores.publication.site,
      workflow: runtimeStores.publication.workflow,
      connectionFeature: await createApplicationMySQLConnections({
        storage: runtimeStores.publication.connections,
        stateRoot: config.stateRoot,
        requireProject: requireDocumentProject,
        sourceRoots: nativeSourceRoots,
      }),
      sources: mysqlPublicationSources(
        siteBuildFeature.service,
        backend.feature.service,
        { spaces: fileDocuments.spaces, requireProject: requireFileDocumentProject },
        nativeSourceRoots,
      ),
      socialSources: routeMySQLSocialSources(
        mysqlSocialSources(backend.feature.service, publishingFeature.variants.repository, backend.feature.assets),
        fileSocialSources(
          {
            variants: publishingFeature.variants,
            reference: (id) => publishingFeature.variants.repository.files.reference(id),
            queries: fileDocuments.queries,
            spaces: fileDocuments.spaces,
            assets: fileDocuments.assets,
            requireProject: requireFileDocumentProject,
          },
          "async",
        ),
        async (id) => (await publishingFeature.variants.repository.files.reference(id))?.source.projectId,
      ),
      owner: resolveOwner,
    });
    return {
      editorialFeature,
      publishingFeature,
      siteBuildFeature,
      sitePublicationFeature,
      startDelivery: () => sitePublicationFeature.start(),
    };
  }
  const publishingFeature = createPublishingFeature(
    new VariantRepository(backend.feature.persistence),
    publicationDocuments.sources,
    publicationDocuments.assets,
    pluginFeature.templates,
    new PublicationVariantFiles(join(config.stateRoot, "publication-variants")),
  );
  if (projects.driver !== "sqlite") throw new Error("Document persistence selection is inconsistent");
  const requireSQLiteDocumentProject = documentProjectGuard((id) => projects.catalog.project(id));
  const publicationDb = backend.feature.persistence;
  const sitePublicationFeature = createSitePublicationFeature({
    workflow: (kind, now) => new WorkflowRepository(publicationDb, kind, now),
    openSiteStore: () => new PublicationRepository(publicationDb),
    connectionFeature: createApplicationSQLiteConnections({
      db: backend.feature.persistence,
      stateRoot: config.stateRoot,
      requireProject: (id) => mapMetadata(requireSQLiteDocumentProject(id), () => undefined),
      sourceRoots: () => [
        config.documentContentRoot,
        config.documentAssetRoot,
        ...backend.feature.persistence
          .query<{ sourceRoot: string }, []>("SELECT sourceRoot FROM document_spaces")
          .all()
          .map((space) => space.sourceRoot),
      ],
    }),
    sources: publicationSources(siteBuildFeature.service, backend.feature.service, {
      spaces: fileDocuments.spaces,
      requireProject: requireFileDocumentProject,
    }),
    socialSources: routeSocialSources(
      socialSources(backend.feature.service, publishingFeature.variants.repository, backend.feature.assets),
      fileSocialSources(
        {
          variants: publishingFeature.variants,
          reference: (id) => publishingFeature.variants.repository.files.reference(id),
          queries: fileDocuments.queries,
          spaces: fileDocuments.spaces,
          assets: fileDocuments.assets,
          requireProject: requireFileDocumentProject,
        },
        "sync",
      ),
      (id) => publishingFeature.variants.repository.files.reference(id)?.source.projectId,
    ),
    owner: resolveOwner,
  });
  return { editorialFeature, publishingFeature, siteBuildFeature, sitePublicationFeature, startDelivery: () => {} };
}
