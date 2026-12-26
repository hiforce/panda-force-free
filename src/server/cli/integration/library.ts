import { CliError, cliId, cliObject, cliText } from "../../../shared/cli/contracts.js";
import type { BotConfig } from "../../../shared/bots/contracts.js";
import type { ManagedTemplate } from "../../../shared/templates/catalog.js";
import type { CreationArtifact, CreationTaskView } from "../../../shared/creation/contracts.js";
import { CREATION_OUTPUT_TYPES } from "../../../shared/creation/contracts.js";
import { creationUuid } from "../../creation/validation.js";
import type { CreationService } from "../../creation/service.js";
import type { TemplateCatalog } from "../../templates/catalog.js";
import type { SkillCatalog } from "../../skills/catalog/service.js";
import { CREATIVE_ASSET_KINDS, type CreativeAsset } from "../../../shared/creative/assets.js";
import type { FileCreativeAssetReader } from "../../creative/assets/reader.js";
import type { MemorySourceConfiguration } from "../../../shared/project-memory/contracts.js";
import type { ProjectMemory } from "../../project-memory/service.js";
import type { CliApplicationHandler, CliContentCommands } from "../commands.js";

const creationStates = ["queued", "running", "committing", "succeeded", "replied", "failed", "cancelled"];

function publicTemplate({
  key,
  reference,
  templateType,
  categories,
  label,
  publisher,
  license,
  compatibility,
}: ManagedTemplate) {
  return {
    id: key,
    reference,
    version: reference.version,
    type: templateType,
    categories,
    label,
    publisher,
    license,
    compatibility,
  };
}

function publicAssistant({
  id,
  code,
  name,
  active,
  model,
  runtimeId,
  effort,
  persona,
  createdAt,
  revision = 0,
  acceptingTasks = true,
}: BotConfig) {
  return { id, code, name, active, model, runtimeId, effort, persona, createdAt, revision, acceptingTasks };
}

function publicAsset({ id, kind, title, locale, version, source, createdAt, updatedAt }: CreativeAsset) {
  return { id, kind, title, locale, version, source, createdAt, updatedAt };
}

export function publicArtifact(artifact: CreationArtifact | null, project: string) {
  if (!artifact || artifact.projectId !== project) return null;
  if (artifact.kind === "document") {
    const { kind, projectId, documentId, revisionId, revision, title } = artifact;
    return { kind, projectId, documentId, revisionId, revision, title };
  }
  return artifact;
}

function creationSummary(task: CreationTaskView) {
  const { id, projectId, state, generation, createdAt, updatedAt, failure, outputType, cancelRequested } = task;
  return {
    id,
    projectId,
    state,
    generation,
    createdAt,
    updatedAt,
    failure,
    outputType,
    cancelRequested,
    artifact: publicArtifact(task.artifact, projectId),
  };
}

export function cliLibraryCommands(options: {
  authorize(owner: string, project: string, write?: boolean): Promise<void>;
  administrator(owner: string): Promise<void>;
  templates: Pick<TemplateCatalog, "list" | "getMany">;
  skills: Pick<SkillCatalog, "template" | "activate" | "detail" | "setExports" | "remove">;
  assistants: {
    list(owner: string): Promise<readonly BotConfig[]>;
    read(owner: string, id: string): Promise<BotConfig>;
    keys(owner: string, id: string): Promise<unknown[]>;
    configure(owner: string, input: Record<string, unknown>, id?: string, revision?: number): Promise<BotConfig>;
    issue(owner: string, id: string, input: Record<string, unknown>): Promise<{ key: unknown; secret: string }>;
    revoke(owner: string, id: string, key: string): Promise<unknown>;
  };
  creations(
    owner: string,
    project: string,
  ): Promise<
    | Pick<CreationService, "options" | "list" | "detail" | "submit" | "answer" | "followUp" | "cancel" | "retry">
    | undefined
  >;
  assets(owner: string, project: string): Pick<FileCreativeAssetReader, "list" | "describe">;
  memory: Pick<ProjectMemory, "catalog" | "graphView" | "policies" | "cleanup" | "indexes">;
  sessionMemory: {
    read(owner: string, id: string, project: string): Promise<unknown>;
    update(owner: string, id: string, project: string, input: MemorySourceConfiguration): Promise<unknown>;
  };
}): NonNullable<CliContentCommands["application"]> {
  const scoped = projectScope(options);
  const sharedCatalog =
    (run: (owner: string, args: Record<string, unknown>) => Promise<unknown>): CliApplicationHandler =>
    async ({ owner }, args, signal) => {
      await options.authorize(owner, args.project === undefined ? "personal" : cliId(args.project));
      signal.throwIfAborted();
      return run(owner, args);
    };
  const listCatalog = (skills: boolean) =>
    sharedCatalog(async (owner, args) => {
      const result = await options.templates.list(
        {
          view: "gallery",
          state: "enabled",
          ...(skills ? { registry: "skills" } : {}),
          search: args.query === undefined ? "" : cliText(args.query),
          type: args.type === undefined ? "" : cliText(args.type, 100),
          cursor: args.cursor === undefined ? undefined : cliText(args.cursor, 1000),
          limit: 25,
        },
        owner,
      );
      const entries = result.templates.map(publicTemplate);
      return { [skills ? "skills" : "templates"]: entries, total: result.total, nextCursor: result.nextCursor };
    });
  const readCatalog = (skills: boolean) =>
    sharedCatalog(async (owner, args) => {
      const [entry] = await options.templates.getMany([cliText(args.id, 1400)], owner);
      if (!entry?.state.enabled || entry.state.removed || (skills && entry.reference.registry !== "skills"))
        throw new CliError("notFound", 404);
      if (args.sourceVersion !== undefined && cliText(args.sourceVersion, 100) !== entry.reference.version)
        throw new CliError("notFound", 404);
      const result = publicTemplate(entry);
      if (skills && entry.reference.registry === "skills") {
        const { packageId, version, exportId } = entry.reference;
        return { skill: { ...result, definition: await options.skills.template(packageId, version, exportId) } };
      }
      return { template: result };
    });
  const creation = async (owner: string, project: string) => {
    const service = await options.creations(owner, project);
    if (!service) throw new CliError("notReady", 409);
    return service;
  };
  const skillState =
    (action: "activate" | "deactivate" | "remove"): CliApplicationHandler =>
    async ({ owner }, args, signal) => {
      await options.administrator(owner);
      const version = cliText(args.sourceVersion, 20),
        id = cliText(args.id, 96);
      const command = { id, version, expectedRevision: args.revision, operationId: cliId(args.requestId) };
      signal.throwIfAborted();
      const change = async () => {
        if (action === "activate") return options.skills.activate(command, owner);
        if (action === "remove") return options.skills.remove(command, owner);
        const detail = await options.skills.detail(id, version);
        const exports = detail.package.manifest.skills.map(({ id }) => ({ id, enabled: false }));
        signal.throwIfAborted();
        return options.skills.setExports({ ...command, exports }, owner);
      };
      const installed = await change();
      return { package: { id, version, digest: installed.digest, removed: installed.removed } };
    };
  const assistantState =
    (enabled: boolean): CliApplicationHandler =>
    async ({ owner }, args, signal) => {
      await options.authorize(owner, "personal");
      signal.throwIfAborted();
      return {
        assistant: publicAssistant(
          await options.assistants.configure(
            owner,
            enabled ? { active: true, acceptingTasks: true } : { acceptingTasks: false },
            cliId(args.id),
            assistantRevision(args.revision),
          ),
        ),
      };
    };
  function assistantRevision(value: unknown) {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new CliError("invalidInput");
    return value;
  }
  const assistantFields = [
    "name",
    "instructions",
    "model",
    "runtimeId",
    "effort",
    "avatar",
    "persona",
    "callbackHosts",
  ];
  return {
    "assistants.create": async ({ owner }, args, signal) => {
      await options.authorize(owner, "personal");
      const payload = cliObject(args.payload, ["code", ...assistantFields]);
      signal.throwIfAborted();
      return { assistant: publicAssistant(await options.assistants.configure(owner, payload)) };
    },
    "assistants.update": async ({ owner }, args, signal) => {
      await options.authorize(owner, "personal");
      const payload = cliObject(args.payload, assistantFields);
      signal.throwIfAborted();
      return {
        assistant: publicAssistant(
          await options.assistants.configure(owner, payload, cliId(args.id), assistantRevision(args.revision)),
        ),
      };
    },
    "assistants.enable": assistantState(true),
    "assistants.disable": assistantState(false),
    "assistants.keys.issue": async ({ owner }, args, signal) => {
      await options.authorize(owner, "personal");
      signal.throwIfAborted();
      return options.assistants.issue(owner, cliId(args.id), { name: cliText(args.name, 120), days: args.days });
    },
    "assistants.keys.revoke": async ({ owner }, args, signal) => {
      await options.authorize(owner, "personal");
      signal.throwIfAborted();
      return options.assistants.revoke(owner, cliId(args.id), cliId(args.key));
    },
    "skills.activate": skillState("activate"),
    "skills.deactivate": skillState("deactivate"),
    "skills.remove": skillState("remove"),
    "skills.list": listCatalog(true),
    "skills.read": readCatalog(true),
    "templates.list": listCatalog(false),
    "templates.read": readCatalog(false),
    "assistants.list": async ({ owner }, args, signal) => {
      await options.authorize(owner, "personal");
      const offset = args.offset ?? 0;
      if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw new CliError("invalidInput");
      signal.throwIfAborted();
      const all = await options.assistants.list(owner);
      return {
        assistants: all.slice(offset, offset + 100).map(publicAssistant),
        nextOffset: offset + 100 < all.length ? offset + 100 : null,
      };
    },
    "assistants.read": async ({ owner }, args, signal) => {
      await options.authorize(owner, "personal");
      signal.throwIfAborted();
      const assistant = await options.assistants.read(owner, cliId(args.id));
      return {
        assistant: {
          ...publicAssistant(assistant),
          instructions: assistant.instructions,
          callbackHosts: assistant.callbackHosts,
        },
      };
    },
    "assistants.keys.list": async ({ owner }, args, signal) => {
      await options.authorize(owner, "personal");
      signal.throwIfAborted();
      return { keys: await options.assistants.keys(owner, cliId(args.id)) };
    },
    "creations.options": scoped(async (owner, project) => (await creation(owner, project)).options()),
    "creations.list": scoped(async (owner, project, args) => {
      const state = args.state === undefined ? undefined : cliText(args.state, 30);
      const type = args.type === undefined ? undefined : cliText(args.type, 30);
      if ((state && !creationStates.includes(state)) || (type && !["auto", ...CREATION_OUTPUT_TYPES].includes(type)))
        throw new CliError("invalidInput");
      const tasks = await (await creation(owner, project)).list(owner, project);
      return {
        tasks: tasks
          .filter((task) => (!state || task.state === state) && (!type || task.outputType === type))
          .map(creationSummary),
      };
    }),
    "creations.read": scoped(async (owner, project, args) => {
      const task = await (await creation(owner, project)).detail(owner, cliId(args.id), false, project);
      return {
        task: {
          ...creationSummary(task),
          prompt: task.prompt,
          runtimeId: task.runtimeId,
          model: task.model,
          effort: task.effort,
          question: task.question,
          progress: task.progress.map(({ at, generation, stage, status }) => ({ at, generation, stage, status })),
        },
      };
    }),
    "creations.start": scoped(async (owner, project, args) => {
      const payload = cliObject(args.payload, [
        "treeVersion",
        "parentId",
        "locale",
        "prompt",
        "profileId",
        "selections",
        "runtimeId",
        "model",
        "effort",
        "attachments",
        "outputType",
        "media",
        "dialogue",
      ]);
      const task = await (
        await creation(owner, project)
      ).submit(owner, { ...payload, projectId: project, id: creationUuid(args.requestId) });
      return { task: creationSummary(task) };
    }, true),
    "creations.answer": scoped(async (owner, project, args) => {
      const payload = cliObject(args.payload, ["answers"]);
      const task = await (
        await creation(owner, project)
      ).answer(owner, creationUuid(args.questionId), payload, { taskId: creationUuid(args.id), project });
      return { task: creationSummary(task) };
    }, true),
    "creations.follow-up": scoped(async (owner, project, args) => {
      const payload = cliObject(args.payload, [
        "prompt",
        "selections",
        "runtimeId",
        "model",
        "effort",
        "attachments",
        "outputType",
        "media",
        "dialogue",
      ]);
      const task = await (
        await creation(owner, project)
      ).followUp(owner, creationUuid(args.id), { ...payload, id: creationUuid(args.requestId) }, project);
      return { task: creationSummary(task) };
    }, true),
    "creations.cancel": scoped(
      async (owner, project, args) => ({
        task: creationSummary(await (await creation(owner, project)).cancel(owner, creationUuid(args.id), project)),
      }),
      true,
    ),
    "creations.retry": scoped(
      async (owner, project, args) => ({
        task: creationSummary(
          await (
            await creation(owner, project)
          ).retry(owner, creationUuid(args.id), creationUuid(args.requestId), project),
        ),
      }),
      true,
    ),
    "assets.list": scoped(async (owner, project, args) => {
      const kind = args.type === undefined ? undefined : CREATIVE_ASSET_KINDS.find((value) => value === args.type);
      if (args.type !== undefined && !kind) throw new CliError("invalidInput");
      const cursor = args.cursor === undefined ? undefined : cliText(args.cursor, 4096);
      const page = await options.assets(owner, project).list(project, cursor, "saved", kind);
      return { assets: page.assets.map(publicAsset), nextCursor: page.nextCursor };
    }),
    "assets.read": scoped(async (owner, project, args, signal) => {
      const value = await options.assets(owner, project).describe(project, cliId(args.id), signal);
      if (value.state !== "saved") throw new CliError("notFound", 404);
      if (args.sourceVersion !== undefined && cliText(args.sourceVersion, 128) !== value.version)
        throw new CliError("conflict", 409);
      return { asset: publicAsset(value) };
    }),
    ...memoryCommands(options, scoped),
  };
}

function projectScope(options: Parameters<typeof cliLibraryCommands>[0]) {
  return (
      run: (owner: string, project: string, args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
      write = false,
    ): CliApplicationHandler =>
    async ({ owner }, args, signal) => {
      const project = cliId(args.project);
      await options.authorize(owner, project, write);
      signal.throwIfAborted();
      return run(owner, project, args, signal);
    };
}
function memoryCommands(options: Parameters<typeof cliLibraryCommands>[0], scoped: ReturnType<typeof projectScope>) {
  const cleanup = (action: string) =>
    scoped(async (owner, project, args) => {
      if (project === "personal") throw new CliError("notFound", 404);
      const revision = args.revision;
      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
        throw new CliError("invalidInput");
      if (action === "reindex") {
        if ((await options.memory.cleanup.view(owner, project)).revision !== revision)
          throw new CliError("conflict", 409);
        return { index: await options.memory.indexes.rebuild(owner, project) };
      }
      const { choices } = action === "apply" ? cliObject(args.payload, ["choices"]) : { choices: undefined };
      const command =
        action === "enable" || action === "disable"
          ? { action: "schedule", enabled: action === "enable" }
          : { action, id: args.id, choices };
      const result = await options.memory.cleanup.command(owner, project, { revision, ...command });
      return { revision: result.revision, enabled: result.enabled, running: result.running, failed: result.failed };
    }, true);
  return {
    "memory.cleanup.status": scoped(async (owner, project, args) => {
      if (project === "personal") throw new CliError("notFound", 404);
      const page = args.offset ?? 0;
      if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 0) throw new CliError("invalidInput");
      return options.memory.cleanup.view(owner, project, page);
    }),
    "memory.cleanup.scan": cleanup("scan"),
    "memory.cleanup.all": cleanup("all"),
    "memory.cleanup.resume": cleanup("resume"),
    "memory.cleanup.stop": cleanup("stop"),
    "memory.cleanup.enable": cleanup("enable"),
    "memory.cleanup.disable": cleanup("disable"),
    "memory.cleanup.apply": cleanup("apply"),
    "memory.cleanup.dismiss": cleanup("dismiss"),
    "memory.cleanup.undo": cleanup("undo"),
    "memory.cleanup.reindex": cleanup("reindex"),
    "memory.graph": scoped(async (owner, project, args) => {
      if (project === "personal") throw new CliError("notFound", 404);
      const text = (key: string) => (args[key] === undefined ? undefined : cliText(args[key], 200));
      const focus = args.focus === undefined ? undefined : Number(args.focus);
      if (focus !== undefined && focus !== 1 && focus !== 2) throw new CliError("invalidInput");
      return {
        graph: await options.memory.graphView.read(owner, project, text("topic"), text("plate"), { focus }),
      };
    }),
    "memory.preferences.read": scoped(async (owner, project, args) => {
      if (args.id !== undefined)
        return { preferences: await options.sessionMemory.read(owner, cliId(args.id), project) };
      return {
        preferences:
          project === "personal"
            ? await options.memory.policies.preferences(owner)
            : await options.memory.policies.policy(owner, project),
      };
    }),
    "memory.preferences.update": scoped(async (owner, project, args) => {
      const revision = args.revision;
      if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0)
        throw new CliError("invalidInput");
      if (args.id !== undefined) {
        const { write, recall, paused } = cliObject(args.payload, ["write", "recall", "paused"]);
        const setting = (value: unknown) => value === undefined || value === null || typeof value === "boolean";
        if (
          !setting(write) ||
          !setting(recall) ||
          (paused !== undefined && typeof paused !== "boolean") ||
          (paused === undefined && write === undefined && recall === undefined)
        )
          throw new CliError("invalidInput");
        return {
          preferences: await options.sessionMemory.update(owner, cliId(args.id), project, {
            revision,
            write,
            recall,
            paused,
            revoke: false,
          }),
        };
      }
      if (project === "personal") {
        const { language } = cliObject(args.payload, ["language"]);
        return { preferences: await options.memory.policies.setPreferences(owner, revision, language) };
      }
      const { write, recall } = cliObject(args.payload, ["write", "recall"]);
      if (typeof write !== "boolean" || typeof recall !== "boolean") throw new CliError("invalidInput");
      return { preferences: await options.memory.policies.configure(owner, project, { revision, write, recall }) };
    }, true),
    "memory.read": scoped(async (owner, project, args) => {
      if (project === "personal") throw new CliError("notFound", 404);
      const id = cliId(args.id);
      const entry = (await options.memory.catalog(owner, project)).find((item) => item.id === id);
      if (!entry) throw new CliError("notFound", 404);
      return { entry };
    }),
  };
}
