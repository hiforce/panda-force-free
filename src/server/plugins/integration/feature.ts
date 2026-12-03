import type { SiteExecutor } from "../../builds/executor-port.js";
import type { Route } from "../../http/router.js";
import type { MetadataStore } from "../../../shared/async-value.js";
import type { PluginBundleStore, PluginRegistryStore, SiteSampleStore, TemplateLibraryStore } from "../ports.js";
import type { PluginRegistryServicePort } from "../service.js";
import type { TemplateLibraryMetadata, TemplateLibraryServicePort } from "../library-service.js";
import type { SiteSampleService, SiteSampleServicePort } from "../site-sample-service.js";
import type { InstalledPresentation, SynchronousInstalledPresentation } from "./presentation.js";
import type { SiteBuildPreview } from "../../builds/preview.js";
import type { SiteBuildArtifactStore } from "../../builds/runtime/ports.js";
import type { RouteContext } from "../../http/router.js";
import { PluginRegistryService } from "../service.js";
import { installedPresentation } from "./presentation.js";
import { pluginRoutes } from "./routes.js";
import { TemplateLibraryService } from "../library-service.js";
import { templateFixtureRunner } from "./library-fixtures.js";
import { templateLibraryRoutes } from "./library-routes.js";
import { publishingStyleRoutes } from "./style-routes.js";
import { createSiteSampleFeature } from "./site-sample-feature.js";
import { siteSampleRoutes } from "./site-sample-routes.js";

interface PluginPersistence {
  registry: MetadataStore<PluginRegistryStore>;
  library: TemplateLibraryMetadata;
  samples: MetadataStore<SiteSampleStore>;
}
interface SynchronousPluginPersistence extends PluginPersistence {
  registry: PluginRegistryStore;
  library: TemplateLibraryStore;
  samples: SiteSampleStore;
}
interface PluginOptions {
  owner(context: RouteContext): string;
  persistence: PluginPersistence;
  bundles: PluginBundleStore;
  sampleArtifacts: SiteBuildArtifactStore;
  createSampleExecutor(): SiteExecutor | null;
}
type PluginFeature<S, L, J, P> = P & {
  service: S;
  library: L;
  samples: J;
  samplePreview: (actor: string) => SiteBuildPreview;
  routes: Route[];
  stop(): void;
  close(): Promise<void>;
};
export function createPluginFeature(
  options: PluginOptions & { persistence: SynchronousPluginPersistence },
): PluginFeature<PluginRegistryService, TemplateLibraryService, SiteSampleService, SynchronousInstalledPresentation>;
export function createPluginFeature(
  options: PluginOptions,
): PluginFeature<PluginRegistryServicePort, TemplateLibraryServicePort, SiteSampleServicePort, InstalledPresentation>;
export function createPluginFeature(options: PluginOptions) {
  const { persistence, bundles, sampleArtifacts, createSampleExecutor } = options;
  if (!persistence?.registry || !persistence.library || !persistence.samples) throw new Error("pluginStorageRequired");
  const service = new PluginRegistryService(persistence.registry, bundles);
  const presentation = installedPresentation(service);
  const drafts = persistence.library;
  const samples = createSiteSampleFeature({
    jobs: persistence.samples,
    artifacts: sampleArtifacts,
    executor: createSampleExecutor(),
    drafts,
    themes: presentation.themes,
    captureTheme: presentation.captureTheme,
    authorize: presentation.authorizeBuild,
  });
  const library = new TemplateLibraryService(drafts, templateFixtureRunner(samples.previewFixture), service);
  return {
    service,
    library,
    samples: samples.service,
    samplePreview: samples.preview,
    ...presentation,
    routes: [
      ...pluginRoutes(service, options.owner),
      ...templateLibraryRoutes(library, options.owner),
      ...publishingStyleRoutes(presentation.templates, options.owner),
      ...siteSampleRoutes(samples.service, samples.artifacts, options.owner),
    ],
    stop: () => samples.stop(),
    close: () => samples.close(),
  };
}
