import type { EditorialModel } from "../model/contracts.js";
import type { EditorialRuntimePort } from "../model/runtime.js";
import { EditorialJobWorker } from "./worker-runtime.js";
import type { EditorialService } from "../service.js";
import type { EditorialSources } from "../ports.js";
import type { EditorialJobStore } from "./contracts.js";

export class EditorialWorker extends EditorialJobWorker {
  constructor(
    repository: EditorialJobStore,
    editorial: EditorialService,
    sources: EditorialSources,
    models: ReadonlyMap<string, EditorialModel>,
    now: () => number = Date.now,
    timeoutMs = 120000,
    runtimes?: EditorialRuntimePort,
  ) {
    super(
      repository,
      async (claim, request, proposal) => {
        const commit = await editorial.stagePrepared(claim.row.owner, request, proposal);
        return (clock) => repository.complete(claim, clock, () => commit().proposal.id);
      },
      sources,
      models,
      now,
      timeoutMs,
      runtimes,
    );
  }
}
