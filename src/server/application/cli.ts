import { harnessId } from "../../shared/engine/session-reference.js";
import { DocumentSourceReader } from "../documents/source-reader.js";
import { createSessionDiscovery } from "../conversation/discovery.js";
import { readHarnessSourcePage } from "../harness/source-history.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import { DocumentError } from "../documents/errors.js";
import { CliError } from "../../shared/cli/contracts.js";
import { createCliFeature } from "../cli/integration/feature.js";
import { cliDiscoveryCommands } from "../cli/integration/discovery.js";
import { cliLibraryCommands } from "../cli/integration/library.js";
import { cliJobCommands } from "../cli/integration/jobs.js";
import { cliSessionCommands } from "../cli/integration/sessions.js";
import { cliIngestion } from "../cli/integration/ingestion.js";
import { cliProjectCommands } from "../cli/integration/projects.js";
import { cliUploadCommands, cliExportBundles } from "../cli/integration/uploads.js";
import { cliWorkspaceCommands } from "../cli/integration/workspace.js";
import { cliDocumentCommands } from "../cli/integration/documents.js";
import { cliAdministrationCommands } from "../cli/integration/administration.js";
import { cliDeliveryCommands } from "../cli/integration/delivery.js";
import { cliContentCommands } from "../cli/integration/content.js";
import type { CliContentCommands } from "../cli/commands.js";
import { publicationOwner } from "../connections/integration/identity.js";
import type { createBotFeature } from "../bots/feature.js";
import type { createDatabaseManagementFeature } from "./database/management/feature.js";
import type { mediaBrokerClient } from "../creation/integration/media-executors/broker.js";
import type { OriginalStorageFeature } from "../object-storage/feature.js";
import type { RuntimeServices } from "./runtime-services.js";
import type { ApplicationConfig } from "./types.js";
import type { createApplicationAuthentication } from "./authentication.js";
import type { ApplicationProjects } from "./projects.js";
import type { ApplicationDocuments } from "./documents.js";
import type { createApplicationExtensions } from "./extensions.js";
import type { createApplicationContent } from "./content.js";
import type { createApplicationPublication } from "./publication.js";
import type { createApplicationConversationFeatures } from "./conversations.js";

type Authentication = Awaited<ReturnType<typeof createApplicationAuthentication>>;
type CommandGroup = NonNullable<CliContentCommands["application"]>;

interface ApplicationCliOptions {
  config: Pick<ApplicationConfig, "stateRoot" | "version" | "defaultCwd" | "fileRoots" | "authMode" | "host" | "port">;
  database?: Parameters<typeof createCliFeature>[0]["database"];
  authentication: Pick<Authentication, "authState" | "resolveOwner" | "localAccountFeature" | "runtimeAuthority">;
  projectCatalog: ApplicationProjects["catalog"];
  documents: Pick<ApplicationDocuments, "contentAccess" | "scopedDocuments" | "projectWorkspaces">;
  conversations: Awaited<ReturnType<typeof createApplicationConversationFeatures>>;
  content: Awaited<ReturnType<typeof createApplicationContent>>;
  extensions: Awaited<ReturnType<typeof createApplicationExtensions>>;
  publication: Awaited<ReturnType<typeof createApplicationPublication>>;
  botFeature: ReturnType<typeof createBotFeature>;
  databaseManagement: Pick<ReturnType<typeof createDatabaseManagementFeature>, "service">;
  originalStorage: OriginalStorageFeature;
  creationMediaExecutors?: ReturnType<typeof mediaBrokerClient>;
  native: Pick<RuntimeServices, "directoryPolicy" | "threadHub" | "request" | "broadcast">;
  applicationReady(): Promise<boolean>;
  clustered: boolean;
  localBootstrap: boolean;
}

function applicationCliAccess(options: ApplicationCliOptions) {
  const {
    projectCatalog,
    documents: { contentAccess, scopedDocuments },
    content: { personalContent, creationFeature },
    authentication: { runtimeAuthority },
    native: { threadHub, directoryPolicy, request },
  } = options;
  const authorizeCliProject = async (owner: string, project: string) => {
    if (!runtimeAuthority.isInstallationOwner(owner)) throw new DocumentError("notFound", 404);
    if (project !== "personal") await projectCatalog.project(project);
    await contentAccess.require(owner, project, "read");
  };
  async function cliProjectAccess(owner: string, project: string, write = false) {
    await authorizeCliProject(owner, project);
    if (write) await contentAccess.require(owner, project, "contribute");
  }
  function cliDocuments(owner: string, project: string, write = false) {
    return project === "personal"
      ? personalContent.forOwner(owner).then(({ documents }) => documents)
      : Promise.resolve(scopedDocuments(owner, write ? "contribute" : "read"));
  }
  const cliAssetReader = (owner: string, project: string) =>
    project === "personal" ? personalContent.readCreations(owner) : scopedDocuments(owner, "read").creations;
  const cliCreationService = async (owner: string, project: string) =>
    project === "personal" ? (await personalContent.forOwner(owner)).creation?.cliService : creationFeature.service;
  const cliPrincipal = async (owner: string) => {
    const principal = await runtimeAuthority.forStoredOwner(owner);
    if (!principal) throw new CliError("forbidden", 403);
    return principal;
  };
  const cliNativeRead = async (id: string) => {
    const thread = await threadHub.getThreadMetadata(id);
    if (!(await directoryPolicy.admit(thread))) throw new DocumentError("notFound", 404);
    return thread as SessionSummary;
  };
  const cliNativeDiscovery = createSessionDiscovery({
    request: async (method, input) => directoryPolicy.list(method, await request(method, input), cliNativeRead),
  });
  const authorizeCliAdmin = async (owner: string) => {
    await authorizeCliProject(owner, "personal");
    if (!(await cliPrincipal(owner)).administrator) throw new CliError("forbidden", 403);
  };

  return {
    authorizeCliProject,
    authorizeCliAdmin,
    cliProjectAccess,
    cliDocuments,
    cliAssetReader,
    cliCreationService,
    cliPrincipal,
    cliNativeRead,
    cliNativeDiscovery,
  };
}
type CliAccess = ReturnType<typeof applicationCliAccess>;

function applicationCliProjects(options: ApplicationCliOptions, access: CliAccess): CommandGroup {
  const {
    projectCatalog,
    documents: { contentAccess, projectWorkspaces },
    conversations: { harness: harnessFeature, memory: projectMemoryFeature },
    authentication: { localAccountFeature },
    native: { broadcast, directoryPolicy },
  } = options;
  const { authorizeCliProject, authorizeCliAdmin, cliPrincipal, cliNativeRead } = access;
  return {
    ...cliProjectCommands({
      authorize: async (owner, project) => {
        await authorizeCliProject(owner, project);
        await contentAccess.require(owner, project, "contribute");
      },
      administrator: authorizeCliAdmin,
      create: (owner, input, revision, operationId) => projectWorkspaces.create(input, revision, operationId, owner),
      update: async (input, revision) => projectCatalog.save(input, revision),
      project: async (id) => projectCatalog.project(id),
      setMember: async (owner, project, id, role, revision) => {
        const member = (await localAccountFeature?.accounts.projectDirectory())?.find((row) => row.id === id);
        if (!member) throw new CliError("notFound", 404);
        await contentAccess.service.set(owner, { project, owner: member.owner, role, revision });
        return { revision: (await contentAccess.service.grants(owner, project)).revision };
      },
      membership: async (id) => (await projectCatalog.sessionMembership(id))?.projectId,
      sessionProject: async (owner, id) => {
        const principal = await cliPrincipal(owner);
        if (!principal.administrator) throw new CliError("notFound", 404);
        const managedId = harnessId(id);
        if (managedId) {
          const managed = (await harnessFeature.conversations.list(principal)).find((item) => item.id === managedId);
          if (!managed) throw new CliError("notFound", 404);
          return managed.projectId;
        }
        await cliNativeRead(id);
        return null;
      },
      assign: async (owner, project, id, revision) => {
        const principal = await cliPrincipal(owner);
        if (!principal.administrator) throw new CliError("notFound", 404);
        const managedId = harnessId(id);
        if (managedId)
          return harnessFeature.conversations.withAssignmentCheckpoints(principal, [managedId], async (sessions) =>
            projectCatalog.assign(project, sessions, revision),
          );
        const native = await cliNativeRead(id);
        return projectCatalog.assign(project, [{ ...native, updatedAt: Number(native.updatedAt) || 0 }], revision);
      },
      detach: async (owner, project, id, revision) => {
        const principal = await cliPrincipal(owner);
        if (!principal.administrator) throw new CliError("notFound", 404);
        const managedId = harnessId(id);
        const detach = async () => {
          const snapshot = await projectCatalog.forgetSession(id, { projectId: project, revision });
          if (!snapshot) throw new CliError("notFound", 404);
          return snapshot;
        };
        const memory = projectMemoryFeature.service;
        if (managedId)
          return harnessFeature.conversations.detachProject(principal, managedId, project, (tx) =>
            memory.sourceChanges.withSessionDetachment(owner, project, { kind: "managed", id: managedId }, detach, tx),
          );

        const native = await cliNativeRead(id);
        if (native.status?.type === "active") throw new CliError("conflict", 409);
        return memory.sourceChanges.withSessionDetachment(owner, project, { kind: "native", id }, detach);
      },
      changed: (snapshot) => broadcast({ type: "project-catalog/changed", ...directoryPolicy.snapshot(snapshot) }),
    }),
    "projects.members.list": async ({ owner }, { project }, signal) => {
      const projectId = String(project);
      await authorizeCliProject(owner, projectId);
      if (!localAccountFeature || projectId === "personal") throw new CliError("notFound", 404);
      const membership = await contentAccess.service.projectMembership(owner, projectId);
      if (!membership) throw new CliError("forbidden", 403);
      signal.throwIfAborted();
      const roles = new Map(
        membership.grants.filter(({ role }) => role !== "blocked").map(({ owner, role }) => [owner, role]),
      );
      const directory = await localAccountFeature.accounts.projectDirectory();
      const members = directory.flatMap(({ id, username, owner }) => {
        const creator = owner === membership.owner;
        const role = creator ? "contributor" : roles.get(owner);
        return role ? [{ id, username, role, creator }] : [];
      });
      return { revision: membership.revision, members };
    },
  };
}

function applicationCliKnowledgeRules(
  options: ApplicationCliOptions,
  { authorizeCliProject }: CliAccess,
): CommandGroup {
  const {
    documents: { contentAccess },
    content: { searchFeature },
  } = options;
  return {
    "knowledge.rules.list": async ({ owner }, { project }, signal) => {
      const projectId = String(project);
      await authorizeCliProject(owner, projectId);
      signal.throwIfAborted();
      return { rules: [await searchFeature.rulePolicy(owner, projectId)] };
    },
    "knowledge.rules.read": async ({ owner }, { project, id }, signal) => {
      const projectId = String(project);
      await authorizeCliProject(owner, projectId);
      signal.throwIfAborted();
      const rule = await searchFeature.rulePolicy(owner, projectId);
      if (rule.id !== id) throw new CliError("notFound", 404);
      return { rule };
    },
    "knowledge.rules.create": async ({ owner }, { project, payload }, signal) => {
      const projectId = String(project);
      await authorizeCliProject(owner, projectId);
      await contentAccess.require(owner, projectId, "contribute");
      signal.throwIfAborted();
      return { rule: await searchFeature.changeRulePolicy(owner, projectId, undefined, 0, payload, signal) };
    },
    "knowledge.rules.update": async ({ owner }, { project, id, revision, payload }, signal) => {
      const projectId = String(project);
      await authorizeCliProject(owner, projectId);
      await contentAccess.require(owner, projectId, "contribute");
      if (typeof id !== "string" || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1)
        throw new CliError("invalidInput");
      signal.throwIfAborted();
      return { rule: await searchFeature.changeRulePolicy(owner, projectId, id, revision, payload, signal) };
    },
  };
}

function applicationCliCommands(
  options: ApplicationCliOptions,
  access: CliAccess,
  cliWorkspace: ReturnType<typeof cliWorkspaceCommands>,
) {
  const {
    config,
    applicationReady,
    projectCatalog,
    creationMediaExecutors,
    originalStorage,
    databaseManagement,
    authentication: { localAccountFeature },
    documents: { contentAccess },
    content: { knowledgeFeature },
    conversations: { harness: harnessFeature, memory: projectMemoryFeature },
    extensions: { skillFeature, templateCatalogFeature },
    publication: { siteBuildFeature, sitePublicationFeature },
    native: { threadHub },
    botFeature,
  } = options;
  const { defaultCwd, fileRoots } = config;
  const {
    authorizeCliProject,
    authorizeCliAdmin,
    cliProjectAccess,
    cliPrincipal,
    cliCreationService,
    cliAssetReader,
    cliDocuments,
    cliNativeRead,
    cliNativeDiscovery,
  } = access;
  const projectCommands = applicationCliProjects(options, access);
  const ruleCommands = applicationCliKnowledgeRules(options, access);
  return cliDiscoveryCommands(
    {
      version: config.version,
      ready: applicationReady,
      requireOwner: (owner) => authorizeCliProject(owner, "personal"),
      projects: async () => (await projectCatalog.snapshot()).projects,
      revision: async () => (await projectCatalog.snapshot()).revision,
      project: async (id) => projectCatalog.project(id),
      projectRoles: async (owner, projects) => (await contentAccess.service.viewProjects(owner, projects)).projects,
      runtimes: async (owner) => harnessFeature.registry.catalog(await cliPrincipal(owner)),
      mediaConfigured: creationMediaExecutors !== undefined,
      artifactsConfigured: true,
      transfersConfigured: true,
    },
    {
      ...cliAdministrationCommands({
        administrator: authorizeCliAdmin,
        probe: async (owner, id) => harnessFeature.registry.probe(await cliPrincipal(owner), id, defaultCwd),
        storage: () => originalStorage.configuration.read(),
        database: () => databaseManagement.service.overview(true),
        users: localAccountFeature?.accounts,
        invite: localAccountFeature?.invite,
        runtimeEnabled: async (owner, id, revision, enabled) =>
          harnessFeature.registry.setEnabled(await cliPrincipal(owner), id, revision, enabled),
      }),
      ...projectCommands,
      ...cliLibraryCommands({
        administrator: authorizeCliAdmin,
        authorize: cliProjectAccess,
        templates: templateCatalogFeature.catalog,
        skills: skillFeature.catalog,
        assistants: {
          list: async (owner) => botFeature.listAssistants(owner),
          read: async (owner, id) => botFeature.readAssistant(owner, id),
          keys: (owner, id) => botFeature.assistantKeys(owner, id),
          configure: botFeature.configureAssistant,
          issue: botFeature.issueAssistantKey,
          revoke: botFeature.revokeAssistantKey,
        },
        creations: cliCreationService,
        assets: cliAssetReader,
        memory: projectMemoryFeature.service,
        sessionMemory: {
          read: async (owner, reference, project) => {
            const id = harnessId(reference);
            if (!id) throw new CliError("invalidInput");
            return projectMemoryFeature.sessions.settings(await cliPrincipal(owner), id, project);
          },
          update: async (owner, reference, project, input) => {
            const id = harnessId(reference);
            if (!id) throw new CliError("invalidInput");
            return projectMemoryFeature.sessions.configure(await cliPrincipal(owner), id, input, project);
          },
        },
      }),
      ...cliJobCommands({
        authorize: authorizeCliProject,
        creations: cliCreationService,
        knowledge: knowledgeFeature.service,
      }),
      ...cliSessionCommands({
        authorize: cliProjectAccess,
        principal: cliPrincipal,
        managed: harnessFeature.conversations,
        memberships: async () =>
          new Map((await projectCatalog.snapshot()).assignments.map(({ id, projectId }) => [id, projectId] as const)),
        membership: async (id) => (await projectCatalog.sessionMembership(id))?.projectId,
        nativeList: (cursor) => cliNativeDiscovery.history({ cursor }),
        nativeRead: cliNativeRead,
        nativeHistory: (id, cwd, cursor) => readHarnessSourcePage(threadHub, id, cwd, cursor),
      }),
      ...ruleCommands,
      "sources.ingest": cliIngestion({
        access: cliProjectAccess,
        documents: async (owner, project) => (await cliDocuments(owner, project)).spaces,
        assets: async (owner, project) => (await cliDocuments(owner, project, true)).creations,
        originals: cliAssetReader,
        sources: new DocumentSourceReader(fileRoots),
      }),
      ...cliWorkspace.application,
      ...cliDocumentCommands({
        authorize: cliProjectAccess,
        documents: cliDocuments,
      }),
      ...cliDeliveryCommands({
        authorize: cliProjectAccess,
        builds: siteBuildFeature.service,
        website: sitePublicationFeature.service,
        social: sitePublicationFeature.social,
        targets: async (owner, project) => {
          const [website, social] = await Promise.all([
            sitePublicationFeature.connections.list(owner, project),
            sitePublicationFeature.accounts.list(owner, project),
          ]);
          return { website, social };
        },
      }),
    },
  );
}

function createCliIngress(options: ApplicationCliOptions) {
  const {
    config,
    database,
    projectCatalog,
    authentication: { runtimeAuthority, resolveOwner },
    conversations: { memory: projectMemoryFeature },
    documents: { contentAccess, scopedDocuments },
    content: { personalContent, readOriginalSources, knowledgeFeature, searchFeature },
    extensions: { skillFeature, portableTemplateFeature },
    creationMediaExecutors,
  } = options;
  const { fileRoots } = config;
  const access = applicationCliAccess(options);
  const { authorizeCliProject, authorizeCliAdmin, cliAssetReader } = access;
  const cliWorkspace = cliWorkspaceCommands({
    authorize: authorizeCliProject,
    workspace: async (id) => {
      const project = await projectCatalog.project(id);
      if (project.workspace?.state !== "ready") throw new CliError("notReady", 409);
      return project.workspace.path;
    },
    roots: fileRoots,
  });

  return createCliFeature({
    database,
    stateRoot: config.stateRoot,
    owner: resolveOwner,
    authorize: authorizeCliProject,
    commands: {
      ...cliContentCommands({
        authorize: authorizeCliProject,
        media: {
          service: creationMediaExecutors,
          administrator: runtimeAuthority.isInstallationOwner,
        },
        memory: projectMemoryFeature.service,
        originals: readOriginalSources,
        documents: async (owner, project) =>
          project === "personal" ? (await personalContent.forOwner(owner)).documents : scopedDocuments(owner, "read"),
        knowledge: knowledgeFeature.service,
        records: knowledgeFeature.records,
        search: (owner, input, signal) => searchFeature.query(owner, input, signal),
        searchStatus: (owner, project) => searchFeature.status(owner, project),
      }),
      exportBundle: cliExportBundles({
        authorize: authorizeCliAdmin,
        skills: skillFeature.catalog,
        templates: portableTemplateFeature.inspection,
      }),
      upload: cliUploadCommands({
        authorize: async (owner, project, administrative) => {
          await authorizeCliProject(owner, project);
          if (administrative) await authorizeCliAdmin(owner);
          else await contentAccess.require(owner, project, "contribute");
        },
        assets: async (owner, project) =>
          project === "personal"
            ? (await personalContent.forOwner(owner)).documents.creations
            : scopedDocuments(owner, "contribute").creations,
        skills: skillFeature.catalog,
        templates: portableTemplateFeature.installation,
      }),
      workspaceDownload: cliWorkspace.download,
      artifact: async (owner, project, id, version, signal) => {
        await authorizeCliProject(owner, project);
        const reader = cliAssetReader(owner, project);
        const asset = await reader.describe(project, id, signal);
        if (asset.state !== "saved") throw new CliError("notFound", 404);
        if (asset.version !== version) throw new CliError("conflict", 409);
        const original = await reader.resource(project, id, { version, signal });
        if (original.asset.state !== "saved") throw new CliError("notFound", 404);
        if (!original.bytes) throw new CliError("unavailable", 503);
        return { bytes: original.bytes, sha256: original.asset.source.digest };
      },
      application: applicationCliCommands(options, access, cliWorkspace),
    },
    report: () => console.warn("[cli] Client authentication is unavailable"),
  });
}

/** Wire only the declared CLI capabilities through the same application authorities as browser ingress. */
export function createApplicationCli(options: ApplicationCliOptions) {
  const {
    config,
    localBootstrap,
    clustered,
    authentication: { authState },
  } = options;
  const { host, port } = config;
  const cliFeature = createCliIngress(options);
  function provisionLocalCli() {
    if (!clustered && config.authMode === "password" && localBootstrap && authState.administrator)
      return cliFeature.provisionLocal(
        publicationOwner(authState, {}),
        "http://" + (host === "::1" ? "[::1]" : "127.0.0.1") + ":" + port,
      );
  }

  return { cliFeature, provisionLocalCli };
}
