import type { SiteThemeCatalog } from "../../shared/presentation/themes.js";
import type { DocumentIngestion } from "./ingestion/service.js";
import type { DocumentRepository } from "./document-repository.js";
import type { SpaceRepository } from "./space-repository.js";
import type { DocumentSourceReader } from "./source-reader.js";
import { DocumentWorkflows } from "./document-workflows.js";
import { DocumentSpaceProvisioning } from "./space-provisioning.js";

/** Application operations coordinate repositories without owning HTTP or engine execution. */
export class DocumentService extends DocumentWorkflows<"sync"> {
  private readonly provisioning: DocumentSpaceProvisioning<"sync">;

  constructor(
    readonly spaces: SpaceRepository,
    readonly documents: DocumentRepository,
    readonly sources: DocumentSourceReader,
    managedRoot: string,
    requireProject: (id: string) => unknown,
    readonly ingestion: DocumentIngestion,
    readonly themes: SiteThemeCatalog,
  ) {
    super("sync", spaces, documents, requireProject);
    this.provisioning = new DocumentSpaceProvisioning("sync", {
      sources,
      managedRoot,
      spaces,
      themes,
      projectAccess: requireProject,
      space: (id) => this.space(id),
    });
  }
  createSpace(value: unknown) {
    return this.provisioning.create(value);
  }
  updateTheme(id: string, value: Record<string, unknown>) {
    return this.provisioning.updateTheme(id, value);
  }
  async importSource(spaceId: string) {
    return this.ingestion.importSpace(spaceId);
  }
}
