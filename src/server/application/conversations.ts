import { join } from "node:path";
import type { EngineDriver } from "../../shared/engine/contracts.js";
import type { CreationMaterialPort } from "../creation/materials.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { createHarnessFeature, type HarnessFeatureOptions } from "../harness/feature.js";
import { HarnessMaterials } from "../harness/materials.js";
import { readHarnessSourcePage } from "../harness/source-history.js";
import { harnessHistoryLookupCommand } from "../harness/history-lookup-command.js";
import { harnessProfiles } from "../harness/profiles.js";
import { createHarnessWorkspace, resolveHarnessWorkspaceDirectory } from "../harness/workspaces.js";
import { attachmentInstructions } from "../workspace/attachment-workspace.js";
import { JsonlHarnessHistory } from "../harness/storage/history.js";
import { HarnessHistoryMaintenance } from "../harness/storage/history-maintenance.js";
import { SQLiteHarnessMetadata } from "../harness/storage/sqlite.js";
import { createProjectMemoryFeature, type ProjectMemoryFeatureOptions } from "./project-memory.js";
import { memorySessionOperations } from "../project-memory/session-operations.js";
import { memorySessionHttp } from "../project-memory/integration/session-http.js";

type Options = Omit<
  HarnessFeatureOptions,
  "metadata" | "history" | "materials" | "memory" | "memoryVisuals" | "profiles" | "historyCommand" | "workspaces"
> &
  Pick<
    ProjectMemoryFeatureOptions,
    "memoryModels" | "memorySearch" | "memoryMaterials" | "memoryCopyDestination" | "memoryPackageStorage"
  > & {
    stateRoot: string;
    browseRoots: readonly string[];
    driver: EngineDriver;
    metadata?: RecordStore;
    materials(): CreationMaterialPort;
    remoteMaterial?(url: string): Promise<{ bytes: Uint8Array; canonicalUrl: string }>;
  };

/** Both features share the committed record and history stores so visibility, provenance and receipts stay atomic. */
export async function createApplicationConversationFeatures(options: Options) {
  const metadata = options.metadata ?? new SQLiteHarnessMetadata(join(options.stateRoot, "data", "harness.sqlite"));
  const { principal } = options;
  const materials = new HarnessMaterials({
    roots: options.browseRoots,
    allows: (path) => options.directoryPolicy.allowsPath(path),
    async owned(owner, id) {
      const port = options.materials();
      const [material] = await port.prepare(owner, [{ materialId: id }]);
      if (!material || !port.readOriginal) return;
      return { id: material.id, name: material.name, bytes: await port.readOriginal(owner, material) };
    },
    remote: options.remoteMaterial,
  });
  const history = new JsonlHarnessHistory(join(options.stateRoot, "harness", "conversations"));
  const projectMemory = createProjectMemoryFeature({
    ...options,
    metadata,
    history,
    principal,
    readLegacySource: (id, cwd) => readHarnessSourcePage(options.nativeHistory, id, cwd),
    preview: (cwd, attachment) => materials.memoryPreview(cwd, attachment),
  });
  const historyMaintenance = new HarnessHistoryMaintenance(
    metadata,
    history,
    Date.now,
    projectMemory.nativeArchiveSources,
  );
  const harness = await createHarnessFeature({
    ...options,
    metadata,
    history,
    principal,
    materials,
    memory: projectMemory.service,
    memoryVisuals: projectMemory.visuals,
    profiles: harnessProfiles(options.stateRoot, options.driver),
    historyCommand: harnessHistoryLookupCommand,
    workspaces: {
      resolveDirectory: resolveHarnessWorkspaceDirectory,
      create: createHarnessWorkspace,
      instructions: (cwd, id) => attachmentInstructions(() => cwd, options.browseRoots, id),
    },
  });
  const sessions = memorySessionOperations(projectMemory.service, metadata, (...args) =>
    harness.conversations.memoryAuthority(...args),
  );
  return {
    harness: { ...harness, routes: harness.routes(memorySessionHttp(sessions)) },
    memory: { ...projectMemory, sessions },
    start() {
      projectMemory.service.start();
      historyMaintenance.start();
      projectMemory.startPackages();
    },
    async close() {
      await harness.close();
      await projectMemory.native.close();
      await projectMemory.service.close();
      await historyMaintenance.close();
      await projectMemory.closePackages();
      await metadata.close();
    },
  };
}
