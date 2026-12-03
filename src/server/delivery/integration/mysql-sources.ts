import type { MetadataStore } from "../../../shared/async-value.js";
import type { SiteBuildService } from "../../builds/service.js";
import type { DocumentService } from "../../documents/service.js";
import type { ProjectDocumentSpaces } from "../../documents/space-port.js";
import { DeliveryError } from "../errors.js";
import type { PublicationSources } from "../ports.js";
import { publicationAccess } from "./source-access.js";
import { capturePublicationSource } from "./source-snapshot.js";
/** File protections re-read native ownership before each effect; no synchronous SQL adapter is involved. */
export function mysqlPublicationSources(
  builds: Pick<SiteBuildService, "publicationSnapshot">,
  documents: {
    spaces: MetadataStore<Pick<DocumentService["spaces"], "get">>;
    listSpaces: MetadataStore<Pick<DocumentService, "listSpaces">>["listSpaces"];
  },
  projects: { spaces: Pick<ProjectDocumentSpaces, "get">; requireProject(id: string): unknown },
  roots: () => Promise<string[]>,
): PublicationSources<Promise<void>> {
  const authorize: PublicationSources<Promise<void>>["authorize"] = async (id, projectId) => {
    const space =
      projectId === undefined ? await documents.spaces.get(id) : (await projects.spaces.get(projectId, id)).space;
    if (projectId !== undefined && space.projectId !== projectId) throw new DeliveryError("notFound", 404);
    const assertCurrent = async () => {
      if (projectId === undefined) {
        await documents.listSpaces(space.projectId);
        if ((await documents.spaces.get(id)).projectId !== space.projectId) throw new DeliveryError("notFound", 404);
      } else await projects.requireProject(projectId);
    };
    await assertCurrent();
    return {
      assertCurrent,
      async assertDestination(path) {
        await assertCurrent();
        publicationAccess(() => {}, [space.sourceRoot, ...(await roots())]).assertDestination(path);
      },
    };
  };
  return {
    authorize,
    capture: capturePublicationSource(builds, authorize, async (id) => (await documents.spaces.get(id)).projectId),
  };
}
