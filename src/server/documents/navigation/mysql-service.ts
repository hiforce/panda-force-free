import type { MySQLProjectDocumentLibrary } from "../mysql-library-service.js";
import type { MySQLDocumentService } from "../mysql-service.js";
import { NavigationBootstrapWorkflow } from "./bootstrap-workflow.js";
import type { MySQLDocumentNavigationRepository } from "./mysql-repository.js";
import { DocumentNavigationWorkflows } from "./source-workflow.js";
import { NavigationStorageSession } from "./workflow-store.js";

export class MySQLProjectDocumentNavigation extends DocumentNavigationWorkflows<"async"> {
  constructor(
    repository: MySQLDocumentNavigationRepository,
    library: MySQLProjectDocumentLibrary,
    documents: MySQLDocumentService,
  ) {
    const session = new NavigationStorageSession<"async">("async", repository);
    super(session, library, documents, new NavigationBootstrapWorkflow(session, library, documents));
  }
}
