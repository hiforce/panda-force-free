import type { ProjectDocumentLibrary } from "../library-service.js";
import type { DocumentService } from "../service.js";
import { NavigationBootstrapWorkflow } from "./bootstrap-workflow.js";
import type { DocumentNavigationRepository } from "./repository.js";
import { DocumentNavigationWorkflows } from "./source-workflow.js";
import { NavigationStorageSession } from "./workflow-store.js";

export class ProjectDocumentNavigation extends DocumentNavigationWorkflows<"sync"> {
  constructor(repository: DocumentNavigationRepository, library: ProjectDocumentLibrary, documents: DocumentService) {
    const session = new NavigationStorageSession<"sync">("sync", repository);
    super(session, library, documents, new NavigationBootstrapWorkflow(session, library, documents));
  }
}
