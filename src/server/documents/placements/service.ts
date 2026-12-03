import type { DocumentService } from "../service.js";
import type { DocumentPlacementRepository } from "./repository.js";
import type { PlacementPolicy } from "./ports.js";
import { DocumentPlacementWorkflow } from "./workflow.js";

export type { PlacementPolicy } from "./ports.js";
export { compatibleDocumentLocale as compatiblePlacementLocale } from "../../../shared/documents/locales.js";

export class DocumentPlacements extends DocumentPlacementWorkflow<"sync"> {
  declare readonly repository: DocumentPlacementRepository;

  constructor(
    repository: DocumentPlacementRepository,
    documents: DocumentService,
    policy?: (id: string) => PlacementPolicy,
  ) {
    super("sync", repository, documents, policy);
  }
}
