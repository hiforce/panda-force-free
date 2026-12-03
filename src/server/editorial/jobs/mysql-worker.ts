import type { EditorialModel } from "../model/contracts.js";
import type { EditorialRuntimePort } from "../model/runtime.js";
import { EditorialJobWorker } from "./worker-runtime.js";
import type { MySQLEditorialService } from "../mysql-service.js";
import type { AsyncEditorialSources } from "../async-ports.js";
import type { AsyncEditorialJobStore } from "./contracts.js";

export class MySQLEditorialWorker extends EditorialJobWorker {
  constructor(
    repository: AsyncEditorialJobStore,
    editorial: MySQLEditorialService,
    sources: AsyncEditorialSources,
    models: ReadonlyMap<string, EditorialModel>,
    now: () => number = Date.now,
    timeoutMs = 120000,
    runtimes?: EditorialRuntimePort,
  ) {
    super(
      repository,
      async (claim, request, proposal) => {
        const commit = await editorial.stagePrepared(claim.row.owner, request, proposal);
        return (clock) => repository.complete(claim, clock, async () => (await commit()).proposal.id);
      },
      sources,
      models,
      now,
      timeoutMs,
      runtimes,
    );
  }
}
