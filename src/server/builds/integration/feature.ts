import type { SiteExecutor } from "../executor-port.js";
import type { SiteBuildJobMetadata, BuildMutation } from "../job-port.js";
import type { NativeBuildThemeMetadata } from "../native/ports.js";
import type { BuildAuthorityPort } from "../authority.js";
import type { BuildSources } from "../source-port.js";
import type { SiteBuildArtifactStore } from "../runtime/ports.js";
import { SiteBuildReconciler } from "../reconciler.js";
import { SiteBuildService } from "../service.js";
import { SiteBuildPreview } from "../preview.js";
import { siteBuildRoutes } from "./routes.js";
import { SiteBuildRetention } from "../retention.js";
import type { ResourceBuildInputs } from "../resource-input-port.js";
import { NativeProjectBuildService } from "../native/project-service.js";
import { resourceBuildDispatcher } from "../resource-dispatch.js";
import { legacyBuildRunDispatcher } from "../runtime/legacy-dispatch.js";
import { builtinBuildAuthority } from "../authority.js";
import { SiteBuildError } from "../errors.js";
import type { RouteContext } from "../../http/router.js";
import { reportDiagnostic } from "../../../shared/diagnostics.js";
import { DocumentError } from "../../documents/errors.js";

export function createSiteBuildFeature(options: {
  transaction?: BuildMutation;
  jobs: SiteBuildJobMetadata;
  artifacts: SiteBuildArtifactStore;
  resourceInputs?: ResourceBuildInputs;
  sources: BuildSources;
  executor: SiteExecutor | null;
  authorizeInput?: BuildAuthorityPort;
  nativeThemes?: NativeBuildThemeMetadata;
  owner?: (context: RouteContext) => string;
}) {
  const { jobs, artifacts, resourceInputs: files, executor } = options;
  const retention = new SiteBuildRetention(jobs, artifacts);
  const nativeDispatch =
      files && options.nativeThemes && executor
        ? resourceBuildDispatcher(
            (id) => jobs.resources.identity(id),
            files,
            options.nativeThemes,
            executor,
            async (id) => {
              const job = await jobs.get(id);
              try {
                await options.sources.authorize(job.spaceId, job.projectId);
              } catch (error) {
                if (
                  (error instanceof DocumentError || error instanceof SiteBuildError) &&
                  [400, 401, 403, 404, 409].includes(error.status)
                )
                  throw new SiteBuildError("snapshotUnavailable", error.status);
                throw error;
              }
            },
          )
        : null,
    legacy = executor
      ? legacyBuildRunDispatcher(jobs, executor, options.authorizeInput ?? builtinBuildAuthority)
      : null;
  const reconciler = executor
    ? new SiteBuildReconciler(
        jobs,
        artifacts,
        executor,
        (event) => console.info("[site-build]", JSON.stringify(event)),
        retention,
        options.authorizeInput,
        {
          async start(job, scope) {
            if ((await jobs.get(job.id)).inputProtocol === 2) {
              if (!nativeDispatch) throw new SiteBuildError("resourceBuildExecutorRequired", 503);
              return nativeDispatch.start(job, scope);
            }
            return legacy!.start(job, scope);
          },
        },
      )
    : null;
  const native =
    files && options.nativeThemes
      ? new NativeProjectBuildService(
          jobs.resources,
          files,
          options.nativeThemes,
          () => reconciler?.wake(),
          Date.now,
          options.transaction,
        )
      : undefined;
  const service = new SiteBuildService(
    options.sources,
    jobs,
    artifacts,
    executor,
    reconciler,
    options.authorizeInput,
    native,
    options.transaction,
  );
  let maintenance: Promise<void> | undefined,
    closing: Promise<void> | undefined,
    nextPrune = 0,
    stopped = false;
  const maintain = () => {
    if (stopped || maintenance) return;
    maintenance = service
      .recover()
      .then(async () => {
        if (Date.now() >= nextPrune) {
          await retention.prune();
          nextPrune = Date.now() + 3600000;
        }
      })
      .catch((error) => reportDiagnostic("site-build-maintenance", error))
      .finally(() => {
        maintenance = undefined;
      });
  };
  maintain();
  const timer = setInterval(maintain, 10000);
  timer.unref();
  reconciler?.wake();
  return {
    service,
    routes: siteBuildRoutes(
      service,
      (actor) =>
        new SiteBuildPreview({ requireArtifact: (id) => service.requireArtifact(id, actor) }, artifacts, {
          cacheDurationMs: 0,
        }),
      options.owner,
    ),
    stop: () => {
      clearInterval(timer);
      stopped = true;
      retention.stop();
      reconciler?.stop();
    },
    close() {
      return (closing ??= (async () => {
        clearInterval(timer);
        stopped = true;
        retention.stop();
        reconciler?.stop();
        await service.close();
        await reconciler?.drain();
        await maintenance;
        await retention.drain();
      })());
    },
  };
}
