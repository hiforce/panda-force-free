import type { EditorialMode } from "../../shared/editorial/contracts.js";
import { StorageSession } from "../../shared/storage/session.js";
import type { AsyncEditorialProposalStore, AsyncEditorialSources, EditorialProcessor } from "./async-ports.js";
import { EditorialWorkflow } from "./service.js";

export class MySQLEditorialService extends EditorialWorkflow<"async"> {
  constructor(
    repository: AsyncEditorialProposalStore,
    sources: AsyncEditorialSources,
    processors: ReadonlyMap<EditorialMode, EditorialProcessor>,
  ) {
    const metadata = new StorageSession("async", repository, "editorial");
    super(
      {
        records: repository,
        metadata,
        proposal: (id) =>
          new StorageSession(
            "async",
            {
              transaction: (work) => repository.proposalTransaction(id, work),
            },
            "editorial",
          ),
      },
      sources,
      processors,
    );
  }
}
