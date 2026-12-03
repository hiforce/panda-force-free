import type { MySQLReader } from "../database/mysql-transaction-session.js";
import type { MetadataStore } from "../../shared/async-value.js";
import type { SiteThemeCatalog } from "../../shared/presentation/themes.js";
import type { DocumentIngestion } from "./ingestion/service.js";
import type { MySQLDocumentRepository } from "./mysql-document-repository.js";
import type { MySQLSpaceRepository } from "./mysql-space-repository.js";
import type { DocumentSourceReader } from "./source-reader.js";
import { DocumentWorkflows } from "./document-workflows.js";
import { DocumentSpaceProvisioning } from "./space-provisioning.js";
/** Application operations coordinate repositories without owning HTTP or engine execution. */
export class MySQLDocumentService extends DocumentWorkflows<"async", MySQLReader> {
  private readonly provisioning: DocumentSpaceProvisioning<"async">;

  constructor(
    readonly spaces: MySQLSpaceRepository,
    readonly documents: MySQLDocumentRepository,
    readonly sources: DocumentSourceReader,
    managedRoot: string,
    requireProject: (id: string, reader?: MySQLReader) => unknown,
    readonly ingestion: DocumentIngestion,
    readonly themes: MetadataStore<SiteThemeCatalog>,
  ) {
    super("async", spaces, documents, requireProject);
    this.provisioning = new DocumentSpaceProvisioning("async", {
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
    return await this.ingestion.importSpace(spaceId);
  }
}
