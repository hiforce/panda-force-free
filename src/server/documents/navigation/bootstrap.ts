import type { ProjectDocumentLibrary } from "../library-service.js";
import type { DocumentService } from "../service.js";
import { NavigationBootstrapWorkflow } from "./bootstrap-workflow.js";
import type { DocumentNavigationRepository } from "./repository.js";
import { NavigationStorageSession } from "./workflow-store.js";

export { treePlacements } from "./bootstrap-workflow.js";

export class DocumentNavigationBootstrap extends NavigationBootstrapWorkflow<"sync"> {
  constructor(repository: DocumentNavigationRepository, library: ProjectDocumentLibrary, documents: DocumentService) {
    super(new NavigationStorageSession<"sync">("sync", repository), library, documents);
  }
}
