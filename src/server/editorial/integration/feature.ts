import type { EditorialProposalStore, EditorialSources } from "../ports.js";
import { EditorialService } from "../service.js";
import { richSpacingProcessor } from "../adapters/spacing.js";
import type { EditorialModel } from "../model/contracts.js";
import type { EditorialJobStore } from "../jobs/contracts.js";
import { EditorialJobs } from "../jobs/service.js";
import { EditorialWorker } from "../jobs/worker.js";
import { assembleEditorialRuntime, type EditorialFeatureOptions } from "./feature-runtime.js";

/** SQLite proposal and job ports share the application-selected transaction connection. */
export function createEditorialFeature(
  persistence: { proposals: EditorialProposalStore; jobs: EditorialJobStore },
  sources: EditorialSources,
  options: EditorialFeatureOptions = {},
) {
  const models = options.models ?? new Map<string, EditorialModel>();
  const service = new EditorialService(persistence.proposals, sources, new Map([["spacing", richSpacingProcessor]]));
  const jobs = new EditorialJobs(persistence.jobs, sources, models, Date.now, options.runtimes);
  const worker = new EditorialWorker(persistence.jobs, service, sources, models, Date.now, 120000, options.runtimes);
  return assembleEditorialRuntime(service, jobs, worker, models, options);
}
