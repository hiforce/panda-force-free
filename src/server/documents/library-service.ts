import type { DocumentFolderRepository } from "./folder-repository.js";
import type { ProjectLibraryRepository } from "./library-repository.js";
import type { DocumentService } from "./service.js";
import { ProjectLibraryWorkflows } from "./library-workflows.js";

export { folderPath } from "./library-workflows.js";

export class ProjectDocumentLibrary extends ProjectLibraryWorkflows<"sync"> {
  constructor(
    repository: ProjectLibraryRepository,
    documents: DocumentService,
    managedRoot: string,
    folders: DocumentFolderRepository,
  ) {
    super("sync", repository, documents, managedRoot, folders);
  }
}
