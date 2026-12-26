import { LEGACY_RUNTIME_ID } from "../../../shared/harness/descriptor.js";
import { documentCreationWorkflow, creationExecutionSelections } from "./workflow.js";
import type { SkillCatalog } from "../../skills/catalog/service.js";
import type { FileDocumentNavigation } from "../../documents/files/navigation/service.js";
import type { CreationSubmissionAuthority } from "../submissions.js";
import type { CreationProfiles } from "./profiles.js";
import type { CreationAvailability } from "../../../shared/creation/contracts.js";
import type { SkillCapability } from "../../../shared/skills/contracts.js";
import { CreationError } from "../contracts.js";
import { creationCaptureCapabilities } from "./capabilities.js";

/** Declared capabilities match the actual tool set. Revision-oriented and paid skills keep their own unavailable states. */
export function creationAuthority(options: {
  authorize(owner: string, projectId: string): Promise<void>;
  documents: Pick<FileDocumentNavigation, "tree"> & { revisions?: import("../ports.js").CreationDocumentRevisions };
  profiles: CreationProfiles;
  skills: SkillCatalog;
  rendering?: import("../runtime/rendering.js").CreationRendering;
  original?: CreationSubmissionAuthority["original"];
  enforceMediaSelection?: boolean;
  media?: Pick<import("../media-executors/contracts.js").CreationMediaExecutorPort, "bind">;
}) {
  const authority: CreationSubmissionAuthority = {
    authorize: options.authorize,
    revision: options.documents.revisions?.read,
    original: options.original,
    async target(owner, input) {
      await options.authorize(owner, input.projectId);
      if (input.outputType !== undefined && input.outputType !== "document" && input.outputType !== "auto") {
        const types = (await options.rendering?.available()) ?? [];
        if (!types.includes(input.outputType) && !(input.runtimeId && options.rendering))
          throw new CreationError("unavailable");
      }
      if (input.previousTaskId) return;
      const tree = await options.documents.tree(input.projectId);
      if (
        tree.version < input.treeVersion ||
        (input.parentId !== null && !tree.nodes.some((node) => node.documentId === input.parentId))
      )
        throw new CreationError("conflict");
    },
    ...(options.enforceMediaSelection || options.media
      ? {
          async media(owner, profile, selection) {
            if (selection.source === "harness") {
              if (
                selection.kind !== "image" ||
                !profile.model ||
                !(await options.rendering?.nativeImage?.(owner, profile.runtimeId ?? LEGACY_RUNTIME_ID, profile.model))
              )
                throw new CreationError("runtimeSelectionUnavailable");
              return selection;
            }
            try {
              if (!options.media) throw new CreationError("runtimeSelectionUnavailable");
              return await options.media.bind(owner, selection);
            } catch {
              throw new CreationError("runtimeSelectionUnavailable");
            }
          },
        }
      : {}),
    profile: (id, selection, owner) => options.profiles.resolve(id, selection, owner),
    capture: async (owner, input, requestDigest) => {
      let output = input.outputType;
      if (output === "auto" && input.selections.length) {
        const kinds = await Promise.all(
          input.selections.map(async (selection) => {
            const { package: pack } = await options.skills.detail(selection.packageId, selection.version);
            if (pack.digest !== selection.digest) return;
            return pack.manifest.skills.find((skill) => skill.id === selection.id)?.category;
          }),
        );
        if (kinds.includes("image") && !kinds.some((kind) => kind === "web" || kind === "slides" || kind === "video"))
          output = "image";
      }
      if ((options.enforceMediaSelection || options.media) && input.outputType === "auto" && output === "image")
        throw new CreationError("runtimeSelectionUnavailable");
      const allowed = new Set<SkillCapability>(
        creationCaptureCapabilities(output, (await options.rendering?.available()) ?? []),
      );
      return options.skills.capture(
        {
          id: input.id,
          requestBinding: requestDigest,
          selections:
            input.outputType === undefined
              ? await creationExecutionSelections(options.skills, input.selections)
              : input.selections,
        },
        owner,
        {
          outputType: output && output !== "auto" ? output : "document",
          ...(input.outputType === undefined ? {} : { guidanceOnly: true, workflowRequired: false }),
          available: allowed,
          granted: allowed,
          entitled: new Set(),
        },
      );
    },
  };
  async function availability(): Promise<CreationAvailability> {
    const profiles = await options.profiles.list();
    const defaultWorkflow = await documentCreationWorkflow(options.skills);
    const outputTypes = ["document" as const, ...((await options.rendering?.available()) ?? [])];
    return {
      ...profiles,
      defaultWorkflow,
      capabilities: creationCaptureCapabilities("auto", outputTypes),
      outputTypes,
    };
  }
  return { authority, availability };
}
