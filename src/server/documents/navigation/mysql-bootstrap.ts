import type { MySQLProjectDocumentLibrary } from "../mysql-library-service.js";
import type { MySQLDocumentService } from "../mysql-service.js";
import { NavigationBootstrapWorkflow } from "./bootstrap-workflow.js";
import type { MySQLDocumentNavigationRepository } from "./mysql-repository.js";
import { NavigationStorageSession } from "./workflow-store.js";

export { treePlacements } from "./bootstrap-workflow.js";

export class MySQLDocumentNavigationBootstrap extends NavigationBootstrapWorkflow<"async"> {
  constructor(
    repository: MySQLDocumentNavigationRepository,
    library: MySQLProjectDocumentLibrary,
    documents: MySQLDocumentService,
  ) {
    super(new NavigationStorageSession<"async">("async", repository), library, documents);
  }
}
