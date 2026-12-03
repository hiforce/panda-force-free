import type { SiteExecutor } from "../../builds/executor-port.js";
import type { MetadataStore } from "../../../shared/async-value.js";
import type { SiteSampleStore } from "../ports.js";
import type { SiteThemeMetadataCatalog } from "../presentation-ports.js";
import type { BuildAuthorityPort } from "../../builds/authority.js";
import type { SiteBuildArtifactStore } from "../../builds/runtime/ports.js";
import { SiteBuildPreview } from "../../builds/preview.js";
import type { SiteThemeCatalog } from "../../../shared/presentation/themes.js";
import type { BuildThemeSnapshot } from "../../../shared/builds/theme.js";
import { SiteBuildRetention } from "../../builds/retention.js";
import { BuildRunReconciler } from "../../builds/runtime/reconciler.js";
import { SiteSampleService } from "../site-sample-service.js";
import type { TemplateLibraryStore } from "../ports.js";
import { siteSampleSources } from "./site-sample-sources.js";
import { siteFixturePreview } from "./site-fixture-preview.js";
import { siteSampleRunStore } from "./site-sample-runtime.js";
import { legacyBuildRunDispatcher } from "../../builds/runtime/legacy-dispatch.js";

interface SampleOptions {
  jobs: MetadataStore<SiteSampleStore>;
  artifacts: SiteBuildArtifactStore;
  executor: SiteExecutor | null;
  drafts: MetadataStore<TemplateLibraryStore>;
  themes: SiteThemeMetadataCatalog;
  captureTheme: (theme: ReturnType<SiteThemeCatalog["resolve"]>) => Promise<BuildThemeSnapshot>;
  authorize: BuildAuthorityPort;
}
export function createSiteSampleFeature(options: SampleOptions) {
  const { jobs, artifacts, executor } = options;
  const retention = new SiteBuildRetention(jobs, artifacts);
  const runtimeStore = siteSampleRunStore(jobs);
  const reconciler = executor
    ? new BuildRunReconciler(
        runtimeStore,
        artifacts,
        executor,
        (event) => console.info("[site-sample]", JSON.stringify(event)),
        retention,
        legacyBuildRunDispatcher(runtimeStore, executor, options.authorize),
        "site-sample",
      )
    : null;
  const service = new SiteSampleService(
    jobs,
    siteSampleSources(options),
    () => reconciler?.wake(),
    (id) => artifacts.remove(id),
  );
  const prune = () => {
    void retention.prune().catch(() => console.warn("[site-sample] Artifact retention is temporarily unavailable"));
  };
  prune();
  const timer = setInterval(prune, 3600000);
  timer.unref();
  reconciler?.wake();
  function stop() {
    clearInterval(timer);
    retention.stop();
    reconciler?.stop();
  }
  return {
    service,
    artifacts,
    preview: (actor: string) =>
      new SiteBuildPreview({ requireArtifact: async (id) => service.requireArtifact(id, actor) }, artifacts),
    previewFixture: siteFixturePreview(jobs, artifacts),
    stop,
    async close() {
      stop();
      await service.close();
      await reconciler?.drain();
      await retention.drain();
    },
  };
}
