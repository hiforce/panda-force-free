import { join } from "node:path";
import { HttpSiteExecutor } from "../builds/adapters/http-executor.js";
import { SiteBuildArtifacts } from "../builds/artifacts.js";
import type { SiteExecutor } from "../builds/executor-port.js";
import type { RouteContext } from "../http/router.js";
import { createPluginFeature } from "../plugins/integration/feature.js";
import { FilePluginBundles } from "../plugins/storage/bundles.js";
import { openPluginDatabase } from "../plugins/storage/database.js";
import { SqliteTemplateLibrary } from "../plugins/storage/library.js";
import { SqlitePluginRegistry } from "../plugins/storage/repository.js";
import { SqliteSiteSamples } from "../plugins/storage/site-samples.js";

interface RuntimeOptions {
  stateRoot: string;
  owner(context: RouteContext): string;
  executor?: SiteExecutor | null;
  executorUrl?: string;
  tokenFile?: string;
}

function pluginRuntime(options: RuntimeOptions) {
  const bundles = new FilePluginBundles(join(options.stateRoot, "plugins", "bundles"));
  const sampleArtifacts = new SiteBuildArtifacts(join(options.stateRoot, "plugins", "site-samples"));
  return {
    owner: options.owner,
    bundles,
    sampleArtifacts,
    createSampleExecutor: () =>
      options.executor !== undefined
        ? options.executor
        : options.executorUrl && options.tokenFile
          ? new HttpSiteExecutor(options.executorUrl, options.tokenFile)
          : null,
  };
}

export function createApplicationSQLitePluginFeature(options: RuntimeOptions) {
  const db = openPluginDatabase(join(options.stateRoot, "data", "plugins.sqlite"));
  try {
    const feature = createPluginFeature({
      persistence: {
        registry: new SqlitePluginRegistry(db),
        library: new SqliteTemplateLibrary(db),
        samples: new SqliteSiteSamples(db),
      },
      ...pluginRuntime(options),
    });
    return {
      ...feature,
      async close() {
        await feature.close();
        db.close();
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function createApplicationNativePluginFeature(
  options: RuntimeOptions & { persistence: Parameters<typeof createPluginFeature>[0]["persistence"] },
) {
  return createPluginFeature({ persistence: options.persistence, ...pluginRuntime(options) });
}
