import { ProjectLibraryWorkflows } from "./library-workflows.js";
import type { MySQLDocumentFolderRepository } from "./mysql-folder-repository.js";
import type { MySQLProjectLibraryRepository } from "./mysql-library-repository.js";
import type { MySQLDocumentService } from "./mysql-service.js";

export { folderPath } from "./library-workflows.js";

export class MySQLProjectDocumentLibrary extends ProjectLibraryWorkflows<"async"> {
  constructor(
    repository: MySQLProjectLibraryRepository,
    documents: MySQLDocumentService,
    managedRoot: string,
    folders: MySQLDocumentFolderRepository,
  ) {
    super("async", repository, documents, managedRoot, folders);
  }
}
