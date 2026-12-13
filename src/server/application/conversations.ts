import { SpendingLedger } from "../security/spending/ledger.js";
import { Admission } from "../security/control/admission.js";
import { SecurityPolicy } from "../security/control/policy.js";
import { join, relative, isAbsolute, sep } from "node:path";
import { realpathSync } from "node:fs";
import type { EngineDriver } from "../../shared/engine/contracts.js";
import type { CreationMaterialPort } from "../creation/materials.js";
import type { RecordStore } from "../storage-records/contracts.js";
import { createHarnessFeature, type HarnessFeatureOptions } from "../harness/feature.js";
import { HarnessMaterials } from "../harness/materials.js";
import { readHarnessSourcePage } from "../harness/source-history.js";
import { harnessHistoryLookupCommand } from "../harness/history-lookup-command.js";
import { HarnessModelConnections } from "../harness/model-connections.js";
import { harnessProfiles } from "../harness/profiles.js";
import { createHarnessWorkspace, resolveHarnessWorkspaceDirectory } from "../harness/workspaces.js";
import { attachmentInstructions } from "../workspace/attachment-workspace.js";
import { JsonlHarnessHistory } from "../harness/storage/history.js";
import { HarnessHistoryMaintenance } from "../harness/storage/history-maintenance.js";
import { SQLiteHarnessMetadata } from "../harness/storage/sqlite.js";
import { createProjectMemoryFeature, type ProjectMemoryFeatureOptions } from "./project-memory.js";
import { memorySessionOperations } from "../project-memory/session-operations.js";
import { memorySessionHttp } from "../project-memory/integration/session-http.js";
import { ProjectGitCheckouts } from "../system-connectors/project-git-checkouts.js";
import { projectGitRoutes } from "../system-connectors/project-git-routes.js";
import { GitEndpointPolicy } from "../system-connectors/git-settings.js";
import { createGitWorkspaceFeature } from "../system-connectors/git-workspace-feature.js";
import { gitWorkspaceRoutes } from "../system-connectors/git-workspace-routes.js";
import { createSystemConnectorFeature } from "../system-connectors/feature.js";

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
    gitProjectRoot(owner: string, project: string, prepare: boolean): Promise<string | undefined>;
    gitProjectPath(project: string): Promise<string | undefined>;
    materials(): CreationMaterialPort;
    remoteMaterial?(url: string): Promise<{ bytes: Uint8Array; canonicalUrl: string }>;
  };

/** Both features share the committed record and history stores so visibility, provenance and receipts stay atomic. */
export async function createApplicationConversationFeatures(options: Options) {
  const metadata = options.metadata ?? new SQLiteHarnessMetadata(join(options.stateRoot, "data", "harness.sqlite"));
  const security = new SecurityPolicy(metadata);
  const admission = new Admission(security, new SpendingLedger(metadata));
  const { principal } = options;
  const connectors = createSystemConnectorFeature({ stateRoot: options.stateRoot, metadata, principal });
  const modelConnections = new HarnessModelConnections(connectors.registry, admission);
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
    modelConnections,
    admission,
    profiles: harnessProfiles(options.stateRoot, options.driver, process.env, modelConnections),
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
  const allowsGitPath = (path: string) => {
    if (!options.directoryPolicy.allowsPath(path)) return false;
    return options.browseRoots.some((root) => {
      try {
        const suffix = relative(realpathSync(root), path);
        return suffix === "" || (!isAbsolute(suffix) && suffix !== ".." && !suffix.startsWith(".." + sep));
      } catch {
        return false;
      }
    });
  };
  const gitWorkspaces = await createGitWorkspaceFeature({
    metadata,
    cipher: connectors.cipher,
    registry: connectors.registry,
    allows: allowsGitPath,
    async projectMatches(project, workspace, relativePath) {
      const root = await options.gitProjectPath(project);
      return !!root && join(root, relativePath) === workspace;
    },
  });
  const projectGit = new ProjectGitCheckouts(
    metadata,
    connectors.registry,
    gitWorkspaces.bindings,
    () => (gitWorkspaces.projectCheckoutOnly ? "checkout-only" : gitWorkspaces.available),
    options.gitProjectRoot,
    allowsGitPath,
    new GitEndpointPolicy(),
  );
  if (gitWorkspaces.available || gitWorkspaces.projectCheckoutOnly) await projectGit.recover();
  return {
    metadata,
    security,
    admission,
    connectors: {
      ...connectors,
      routes: [
        ...connectors.routes,
        ...gitWorkspaceRoutes(gitWorkspaces, principal),
        ...projectGitRoutes(projectGit, principal),
      ],
    },
    harness: { ...harness, routes: harness.routes(memorySessionHttp(sessions)) },
    memory: { ...projectMemory, sessions },
    start() {
      projectMemory.service.start();
      historyMaintenance.start();
      projectMemory.startPackages();
    },
    async close() {
      await harness.close();
      await projectGit.close();
      await gitWorkspaces.close();
      await projectMemory.native.close();
      await projectMemory.service.close();
      await historyMaintenance.close();
      await projectMemory.closePackages();
      await metadata.close();
    },
  };
}
