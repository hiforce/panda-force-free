import type { Database } from "bun:sqlite";
import { join } from "node:path";
import type { MetadataStore } from "../../../shared/async-value.js";
import { reportDiagnostic } from "../../../shared/diagnostics.js";
import type { CapturedSourceConsumer, CapturedSourceReader } from "../../../shared/packages/ownership.js";
import type { Route, RouteContext } from "../../http/router.js";
import type { SourceRuntime } from "../../packages/ingestion/runtime.js";
import { createPackageSourceStages } from "../../packages/staging/feature.js";
import type { SourceStageStore } from "../../packages/staging/ports.js";

export interface NativeTemplateOptions<R> {
  stateRoot: string;
  owner(context: RouteContext): string;
  sourceReader: CapturedSourceReader;
  sourceConsumer: CapturedSourceConsumer;
  runtimePool: SourceRuntime;
  persistence?: { registry: R; stages: MetadataStore<SourceStageStore> };
}

export type NativeTemplateFeature<S> = { service: S; routes: Route[]; start(): void; close(): Promise<void> };

interface NativeTemplateService {
  recover(): Promise<void>;
  close(): Promise<void>;
}

interface NativeTemplateAdapter<R, S> {
  directory: string;
  diagnostic: string;
  openDatabase(path: string): Database;
  sqliteRegistry(database: Database): R;
  service(
    registry: R,
    sources: ReturnType<typeof createPackageSourceStages<MetadataStore<SourceStageStore>>>,
    options: NativeTemplateOptions<R>,
  ): S;
  routes(service: S, owner: NativeTemplateOptions<R>["owner"]): Route[];
}

const sourceStageCapacity = {
  ownerBytes: 512 * 1024 * 1024,
  globalBytes: 2 * 1024 * 1024 * 1024,
  ownerItems: 1024,
  globalItems: 2048,
};

export function createNativeTemplateFeature<R, S extends NativeTemplateService>(
  options: NativeTemplateOptions<R>,
  adapter: NativeTemplateAdapter<R, S>,
): NativeTemplateFeature<S> {
  const { persistence } = options;
  if (persistence !== undefined && (!persistence || !persistence.registry || !persistence.stages))
    throw new Error("nativeTemplateStorageRequired");
  const root = join(options.stateRoot, "templates", adapter.directory);
  const sources = createPackageSourceStages({
    root: join(root, "sources"),
    runtimePool: options.runtimePool,
    store: persistence?.stages,
    capacity: sourceStageCapacity,
  });
  let database: Database | undefined;
  try {
    let registry: R;
    if (persistence) registry = persistence.registry;
    else {
      database = adapter.openDatabase(join(root, "registry.sqlite"));
      registry = adapter.sqliteRegistry(database);
    }
    const service = adapter.service(registry, sources, options);
    const routes = adapter.routes(service, options.owner);
    return { service, routes, ...nativeTemplateLifecycle(service, sources, database, adapter.diagnostic) };
  } catch (error) {
    void sources.close().catch((failure) => reportDiagnostic(`${adapter.diagnostic}-source-close`, failure));
    database?.close();
    throw error;
  }
}

function nativeTemplateLifecycle(
  service: NativeTemplateService,
  sources: { close(): Promise<void> },
  database: Database | undefined,
  diagnostic: string,
) {
  let timer: ReturnType<typeof setInterval> | undefined;
  let recovering: Promise<void> | undefined, closing: Promise<void> | undefined;

  function poll() {
    if (recovering || closing) return;
    recovering = service
      .recover()
      .catch((error: unknown) => reportDiagnostic(`${diagnostic}-recovery`, error))
      .finally(() => {
        recovering = undefined;
      });
  }

  return {
    start() {
      if (timer || closing) return;
      poll();
      timer = setInterval(poll, 10000);
      timer.unref();
    },
    close() {
      return (closing ??= (async () => {
        clearInterval(timer);
        try {
          await service.close();
        } finally {
          await recovering;
          try {
            await sources.close();
          } finally {
            database?.close();
          }
        }
      })());
    },
  };
}
