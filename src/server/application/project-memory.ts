import { HarnessError, type HarnessAttachment } from "../../shared/harness/contracts.js";
import { harnessConversationId } from "../../shared/engine/session-reference.js";
import type { MemoryImagePreview } from "../../shared/project-memory/contracts.js";
import type { ConversationHistory } from "../conversation-history/ports.js";
import type { ConversationPrincipal } from "../conversation-history/memory.js";
import type { SessionHistory } from "../conversation-history/ports.js";
import type { RouteContext } from "../http/router.js";
import type { ProjectDirectoryPolicy } from "../projects/directory-policy.js";
import type { ProjectSessionMembership } from "../conversation-history/session-membership.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { legacyMemoryRoute } from "../project-memory/integration/legacy.js";
import { MemoryMaterialPreviews } from "../project-memory/integration/material-previews.js";
import { memoryMaterialText } from "../project-memory/integration/material-text.js";
import { ProjectMemoryMaterialSearch } from "../project-memory/material-search.js";
import { MemoryMaterialVisuals } from "../project-memory/material-visuals.js";
import type { MemoryMaterialStore } from "../project-memory/materials.js";
import type { ModelReviewPort } from "../project-memory/model-review.js";
import { MemoryNativeCopies } from "../project-memory/native-copies.js";
import type { MemoryNativeCopyDestination } from "../project-memory/native-copy-port.js";
import { NativeMemoryJournal } from "../project-memory/native-journal.js";
import type { MemoryPackageStorage } from "../project-memory/package-transport-port.js";
import { RemoteMemoryPackages } from "../project-memory/pmf-remote.js";
import type { MemoryArchiveAuthorize } from "../project-memory/portability.js";
import { nativeMemoryKind } from "../project-memory/records.js";
import { projectMemoryRoutes } from "../project-memory/integration/routes.js";
import type { MemorySearchProviders } from "../project-memory/search-index.js";
import { createProjectMemory } from "../project-memory/service.js";

export interface ProjectMemoryFeatureOptions {
  metadata: RecordStore;
  history: ConversationHistory;
  nativeHistory: Pick<SessionHistory, "getThreadMetadata" | "readCompletedTurns">;
  directoryPolicy: ProjectDirectoryPolicy;
  authorizeProject: MemoryArchiveAuthorize;
  sessionMembership(id: string): Promise<ProjectSessionMembership | null>;
  principal(context: RouteContext): ConversationPrincipal;
  readLegacySource: Parameters<typeof legacyMemoryRoute>[0]["readSource"];
  preview(cwd: string, attachment: HarnessAttachment): Promise<MemoryImagePreview | undefined>;
  memoryModels?: ModelReviewPort;
  memorySearch?: MemorySearchProviders;
  memoryMaterials?: MemoryMaterialStore;
  memoryCopyDestination?: MemoryNativeCopyDestination;
  memoryPackageStorage?: MemoryPackageStorage;
}

export function createProjectMemoryFeature(options: ProjectMemoryFeatureOptions) {
  const { metadata, history, principal } = options;
  const memory = createProjectMemory({
    metadata,
    history,
    authorize: async (source, access) => {
      if (!source.projectId) throw new HarnessError("notFound", 404);
      await options.authorizeProject(source.owner, source.projectId, access);
    },
    pathAllowed: (cwd) => options.directoryPolicy.allowsPath(cwd),
    now: Date.now,
    assignment: (id) => options.sessionMembership(harnessConversationId(id)),
    models: options.memoryModels,
    searchProviders: options.memorySearch,
    materialSearch:
      options.memorySearch && options.memoryMaterials
        ? new ProjectMemoryMaterialSearch(
            metadata,
            options.memorySearch.local,
            { store: options.memoryMaterials, text: memoryMaterialText() },
            options.authorizeProject,
          )
        : undefined,
    legacyMembership: options.sessionMembership,
    authorizeProject: options.authorizeProject,
    captureImage: options.preview,
  });
  const nativeMemory = new NativeMemoryJournal(metadata, history, memory);
  const remotePackages = options.memoryPackageStorage
    ? new RemoteMemoryPackages(metadata, options.memoryPackageStorage, options.authorizeProject)
    : undefined;
  const memoryPreviews = new MemoryMaterialPreviews();
  return {
    service: memory,
    native: nativeMemory,
    visuals: options.memoryMaterials && new MemoryMaterialVisuals(options.memoryMaterials, memoryPreviews),
    nativeArchiveSources: () => metadata.list(nativeMemoryKind),
    routes: [
      legacyMemoryRoute({
        memory,
        journal: nativeMemory,
        principal,
        authorize: options.authorizeProject,
        membership: options.sessionMembership,
        history: options.nativeHistory,
        readSource: options.readLegacySource,
        directory: options.directoryPolicy,
      }),
      ...projectMemoryRoutes({
        memory,
        principal,
        authorize: options.authorizeProject,
        remotePackages,
        materials: options.memoryMaterials,
        previews: memoryPreviews,
        copies: options.memoryCopyDestination && new MemoryNativeCopies(metadata, options.memoryCopyDestination),
      }),
    ],
    startPackages: () => remotePackages?.start(),
    closePackages: () => remotePackages?.close(),
  };
}
