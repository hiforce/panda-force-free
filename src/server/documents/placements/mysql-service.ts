import type { MySQLDocumentService } from "../mysql-service.js";
import type { MySQLDocumentPlacementRepository } from "./mysql-repository.js";
import type { PlacementPolicy } from "./ports.js";
import { DocumentPlacementWorkflow } from "./workflow.js";

export type { PlacementPolicy } from "./ports.js";
export { compatibleDocumentLocale as compatiblePlacementLocale } from "../../../shared/documents/locales.js";

export class MySQLDocumentPlacements extends DocumentPlacementWorkflow<"async"> {
  declare readonly repository: MySQLDocumentPlacementRepository;

  constructor(
    repository: MySQLDocumentPlacementRepository,
    documents: MySQLDocumentService,
    policy?: (id: string) => PlacementPolicy | Promise<PlacementPolicy>,
  ) {
    super("async", repository, documents, policy);
  }
}
