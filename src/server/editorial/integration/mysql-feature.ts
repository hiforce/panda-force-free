import type { AsyncEditorialProposalStore, AsyncEditorialSources } from "../async-ports.js";
import type { EditorialModel } from "../model/contracts.js";
import type { AsyncEditorialJobStore } from "../jobs/contracts.js";
import { MySQLEditorialService } from "../mysql-service.js";
import { StorageSession } from "../../../shared/storage/session.js";
import { EditorialJobWorkflow } from "../jobs/service.js";
import { MySQLEditorialWorker } from "../jobs/mysql-worker.js";
import { richSpacingProcessor } from "../adapters/spacing.js";
import { assembleEditorialRuntime, type EditorialFeatureOptions } from "./feature-runtime.js";

/** The caller binds proposal, job and source completion ports to the same native transaction session. */
export function createMySQLEditorialFeature(
  persistence: { proposals: AsyncEditorialProposalStore; jobs: AsyncEditorialJobStore },
  sources: AsyncEditorialSources,
  options: EditorialFeatureOptions = {},
) {
  const models = options.models ?? new Map<string, EditorialModel>();
  const service = new MySQLEditorialService(
    persistence.proposals,
    sources,
    new Map([["spacing", richSpacingProcessor]]),
  );
  const jobs = new EditorialJobWorkflow(
    persistence.jobs,
    new StorageSession("async", persistence.jobs, "editorial jobs"),
    sources,
    models,
    Date.now,
    options.runtimes,
  );
  const worker = new MySQLEditorialWorker(
    persistence.jobs,
    service,
    sources,
    models,
    Date.now,
    120000,
    options.runtimes,
  );
  return assembleEditorialRuntime(service, jobs, worker, models, options);
}
