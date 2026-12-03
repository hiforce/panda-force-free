import { mapMetadata } from "../../../shared/async-value.js";
import type { SiteBuildService } from "../../builds/service.js";
import { DeliveryError } from "../errors.js";
import type { PublicationSources } from "../ports.js";

export function capturePublicationSource(
  builds: Pick<SiteBuildService, "publicationSnapshot">,
  authorize: PublicationSources<void | Promise<void>>["authorize"],
  findProject: (spaceId: string) => string | Promise<string>,
): PublicationSources["capture"] {
  return async (id, owner) => {
    const { build, artifact } = await builds.publicationSnapshot(id, owner);
    if (build.projectId !== undefined && build.sourceSnapshot?.projectId !== build.projectId)
      throw new DeliveryError("sourceUnavailable", 409);
    const assertion = (await authorize(build.spaceId, build.projectId)).assertCurrent();
    if (assertion !== undefined) await assertion;
    return mapMetadata(build.projectId ?? findProject(build.spaceId), (projectId) => ({
      projectId,
      ...(build.projectId === undefined ? {} : { sourceProjectId: build.projectId }),
      spaceId: build.spaceId,
      artifact,
      build: {
        id: build.id,
        site: build.site,
        engine: build.engine,
        inputHash: build.inputHash,
        sources: build.sources,
        image: build.image,
        ...(build.sourceSnapshot === undefined ? {} : { sourceSnapshot: build.sourceSnapshot }),
      },
    }));
  };
}
