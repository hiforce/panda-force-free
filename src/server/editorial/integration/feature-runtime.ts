import type { EditorialModel } from "../model/contracts.js";
import type { EditorialRuntimePort } from "../model/runtime.js";
import { editorialRunner } from "../jobs/runner.js";
import { editorialRoutes } from "./routes.js";
import { editorialJobRoutes } from "./job-routes.js";

export interface EditorialFeatureOptions {
  models?: ReadonlyMap<string, EditorialModel>;
  configurationInvalid?: boolean;
  runtimes?: EditorialRuntimePort;
}

export function assembleEditorialRuntime<
  Service extends Parameters<typeof editorialRoutes>[0],
  Jobs extends Parameters<typeof editorialJobRoutes>[0],
>(
  service: Service,
  jobs: Jobs,
  worker: Parameters<typeof editorialRunner>[0],
  models: ReadonlyMap<string, EditorialModel>,
  options: EditorialFeatureOptions,
) {
  const runner = editorialRunner(worker);
  return {
    service,
    jobs,
    start: runner.start,
    stop: runner.stop,
    routes: [
      ...editorialRoutes(service),
      ...editorialJobRoutes(jobs, models, runner.wake, !!options.configurationInvalid, !!options.runtimes),
    ],
  };
}
