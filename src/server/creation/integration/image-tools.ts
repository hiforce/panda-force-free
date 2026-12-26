import { isPrimaryRuntime } from "../../../shared/harness/descriptor.js";
import { stableJson } from "../../../shared/stable-json.js";
import type { ApplicationToolCall, ApplicationToolDefinition } from "../../../shared/engine/application-tools.js";
import type { CreationRendering } from "../runtime/rendering.js";
import type { CreationOutputs } from "../outputs.js";
import type { CreationOutputTasks } from "../ports.js";
import { CreationError } from "../contracts.js";
import { creationDigest, creationRecord } from "../validation.js";
import { writeCreationArtifact, nativeArtifactKinds } from "./rendering/artifact-write.js";
import { imageFields, renderCreationImage, type ImageCommandPorts } from "./rendering/image-command.js";
import {
  ImageCapacityRejected,
  type ApplicationImageRenderer,
  type ApplicationRuntimePort,
} from "../../engines/application-tools/runtime-port.js";
import type { HarnessRuntimeView } from "../../../shared/harness/contracts.js";
import { harnessCreationCapabilities } from "../../harness/creation-capabilities.js";
import type { CreationGeneratedOriginals } from "./rendering/generated-originals.js";
import type { CreationArtifactGenerator } from "./rendering/generators.js";
import { creationRenderSlots } from "./rendering/slots.js";
import { CreationOriginalSources, originalReadDefinition, ORIGINAL_READ_TOOL } from "./rendering/original-source.js";
import { renderCreationArtifact } from "./rendering/artifact-command.js";
import { creationToolFailure } from "./rendering/tool-failure.js";

export const RENDER_IMAGE_TOOL = "panda_images_render";
export const SAVE_ARTIFACT_TOOL = "panda_artifacts_save";
export const IMPORT_ARTIFACT_TOOL = "panda_artifacts_import_file";
const MEDIA_JOB_STATUS_TOOL = "panda_media_job_status";
const mediaJobStatusDefinition: ApplicationToolDefinition = {
  name: MEDIA_JOB_STATUS_TOOL,
  description:
    "Look up an executor job ID returned by this creation's image or video tool. This reads the existing job without requesting generation. Ready means the original is available to this creation. Use the same rendering slot and arguments to retrieve its asset handle, then save it explicitly. A locally stopped job may still exist at the provider. Ask the user before submitting a replacement.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["jobId"],
    properties: { jobId: { type: "string", pattern: "^[a-f0-9]{64}$" } },
  },
};
const importDefinition: ApplicationToolDefinition = {
  name: IMPORT_ARTIFACT_TOOL,
  description:
    "Save one finished image, presentation, video or HTML file produced by this Harness in its current workspace. Supply just the filename and the actual artifact kind. This preserves the native original and returns its saved receipt.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "filename", "title"],
    properties: {
      kind: { type: "string", enum: nativeArtifactKinds },
      filename: { type: "string", minLength: 1, maxLength: 200 },
      title: { type: "string", minLength: 1, maxLength: 200 },
    },
  },
};
const definitions: ApplicationToolDefinition[] = [
  {
    name: RENDER_IMAGE_TOOL,
    description:
      "Generate or edit one finished raster image using this task's selected image source. Read all current context first. Use a detailed prompt covering the user's actual subject, labels, composition and style. Omit slot for the first image. slot is a stable integer from 1 to 8: retry the same slot and unchanged prompt to recover the same result without new inference; use a new slot only for a deliberate new candidate. Optional materialIds are images explicitly provided to this task, listed by panda_creation_context. No arbitrary files, paths or URLs. The returned handle belongs only to this task. Inspect the returned image, then save the chosen result with panda_artifacts_save; rendering alone does not complete this task.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["prompt"],
      properties: {
        slot: { type: "integer", minimum: 1, maximum: 8, default: 1 },
        aspectRatio: {
          type: "string",
          pattern: "^[1-9][0-9]{0,3}:[1-9][0-9]{0,3}$",
          description: "Requested composition, e.g. 16:9. Actual dimensions depend on the renderer.",
        },
        title: {
          type: "string",
          minLength: 1,
          maxLength: 200,
          description: "Optional title for automatic saving. Prefer supplying it on panda_artifacts_save.",
        },
        prompt: { type: "string", minLength: 1, maxLength: 65536 },
        materialIds: { type: "array", maxItems: 2, uniqueItems: true, items: { type: "string" } },
        previousImage: {
          type: "boolean",
          description:
            "Use this continuation's authorized previous image as an editing reference. The original remains saved.",
        },
      },
    },
  },
  {
    name: SAVE_ARTIFACT_TOOL,
    description:
      "Save a finished image rendered by panda_images_render as this task's primary artifact. Supply its owned handle and a concise title. Read current context first and apply all updates. This saves the actual original and returns its real artifact receipt; repeating the call returns the same receipt. Never substitute a design brief, prompt or document for the image. The application selects project, identity, filename and permissions.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["kind", "handle", "title"],
      properties: {
        kind: { type: "string", const: "image" },
        handle: { type: "string", pattern: "^[a-f0-9]{64}$" },
        title: { type: "string", minLength: 1, maxLength: 200 },
      },
    },
  },
];
function definitionsForImageSource(
  definitions: readonly ApplicationToolDefinition[],
  {
    primary,
    application,
    external,
    explicitNative,
  }: {
    primary: boolean;
    application?: Pick<ApplicationImageRenderer, "maxReferences" | "maxReferenceBytes">;
    external: boolean;
    explicitNative: boolean;
  },
) {
  const hasImageTool = primary || application || external || explicitNative;
  const exposed = structuredClone(definitions.filter((tool) => tool.name !== RENDER_IMAGE_TOOL || hasImageTool));
  if (application || external) {
    const render = exposed.find((tool) => tool.name === RENDER_IMAGE_TOOL)!;
    const properties = render.inputSchema.properties as { materialIds: { maxItems: number } };
    properties.materialIds.maxItems = application?.maxReferences ?? 0;
    const maxMiB = (application?.maxReferenceBytes ?? 0) / (1024 * 1024);
    render.description += application?.maxReferences
      ? ` Reference image limit: ${application.maxReferences} total, each up to ${maxMiB} MiB.`
      : " This renderer generates from text. Omit materialIds and previousImage.";
    if (external) render.description += " If this call returns a jobId, panda_media_job_status can query it.";
  }
  return exposed;
}

/** The main model receives only task-scoped render handles; provider identities and private paths stay server-side. */
export function creationImageTools(
  options: ImageCommandPorts & {
    outputs: Pick<CreationOutputs, "invoke">;
    tasks: Pick<CreationOutputTasks, "get">;
    applicationImages?: Pick<ApplicationRuntimePort, "creationImage" | "hasCreationImage"> &
      Partial<Pick<ApplicationRuntimePort, "discover" | "creationCapabilities">>;
    generated?: CreationGeneratedOriginals;
    generators?: readonly CreationArtifactGenerator[];
  },
): CreationRendering {
  const installedGenerators = options.generators ?? [],
    kinds = [...new Set(["image", ...installedGenerators.map((g) => g.kind), ...(options.mediaJobs ? ["video"] : [])])];
  const primaryDefinitions = structuredClone(definitions);
  primaryDefinitions[1]!.description =
    "Save this task's finished rendered artifact using its owned handle, true kind and concise title. This persists the original and returns a real receipt. Repeat calls return the same primary. Project, identity, filename and permissions belong to the application. Rendering alone is not a saved artifact; never substitute a brief, outline or script.";
  (primaryDefinitions[1]!.inputSchema.properties as Record<string, unknown>).kind = { type: "string", enum: kinds };
  const { capabilities, nativeImage } = imageCapabilities(options);
  return {
    capabilities,
    nativeImage,
    available: () => availableKinds(options),
    async open(context) {
      const task = context.task,
        profile = context.input.profile,
        media = context.input.media,
        chosenExecutor = media?.source === "executor" ? media : undefined,
        mediaScope = {
          owner: task.owner,
          creationId: task.id,
          projectId: task.projectId,
          inputDigest: task.inputDigest,
        },
        externalImage = chosenExecutor?.kind === "image" ? chosenExecutor : undefined,
        externalVideo = chosenExecutor?.kind === "video" ? chosenExecutor : undefined,
        nativeAllowed = !context.input.mediaPolicy || (media?.kind === "image" && media.source === "harness"),
        needsIllustrations = task.kind === "slides" && media?.kind === "image",
        usesPrimaryRenderer =
          nativeAllowed && profile.engineId === "codex" && (!profile.runtimeId || profile.runtimeId === "codex"),
        applicationImage =
          nativeAllowed && task.kind !== "document" && !usesPrimaryRenderer && profile.runtimeId
            ? await options.applicationImages?.creationImage?.(task.owner, profile.runtimeId).catch(() => undefined)
            : undefined;
      const explicitNative = media?.kind === "image" && media.source === "harness";
      const renderDefinitions = definitionsForImageSource(primaryDefinitions, {
        primary: usesPrimaryRenderer,
        application: applicationImage,
        external: Boolean(externalImage),
        explicitNative,
      });
      if (task.kind === "image") {
        const save = renderDefinitions.find((tool) => tool.name === SAVE_ARTIFACT_TOOL)!;
        save.inputSchema.required = ["handle", "title"];
        (save.inputSchema.properties as Record<string, unknown>).kind = {
          type: "string",
          const: "image",
          default: "image",
        };
      }
      const generators = externalVideo
        ? [
            ...installedGenerators.filter((generator) => generator.kind !== "video"),
            {
              kind: "video" as const,
              definition: {
                name: "panda_videos_generate",
                description:
                  "Generate one video from text with this task's selected video executor. Use the same slot and prompt to resume. If this call returns a jobId, panda_media_job_status can query it. Save the completed handle with panda_artifacts_save as kind:video.",
                inputSchema: {
                  type: "object",
                  additionalProperties: false,
                  required: ["slot", "prompt"],
                  properties: {
                    slot: { type: "integer", minimum: 1, maximum: 8 },
                    prompt: { type: "string", minLength: 1, maxLength: 65536 },
                  },
                },
              },
            },
          ]
        : installedGenerators;
      const sources = new CreationOriginalSources(
        context.input,
        options.assets,
        async () => {
          const materials = new Map((context.input.materials ?? []).map((m) => [m.id, m]));
          for (const update of (await options.messages?.context(task.owner, task.id)) ?? [])
            for (const material of update.payload.materials) materials.set(material.id, material);
          return [...materials.values()];
        },
        options.materials,
      );
      // If the agent finishes without an explicit save, only a single unambiguous original can be promoted.
      const originals = new Map<string, ApplicationToolCall>();
      return {
        async saveSingleImage() {
          if (originals.size !== 1) return;
          const [handle, call] = [...originals][0]!;
          const candidate = creationRecord(call.arguments, imageFields).title;
          const title =
            (typeof candidate === "string" && candidate.trim()) ||
            Array.from(context.input.prompt.trim().replace(/\s+/gu, " ")).slice(0, 80).join("") ||
            "Image";
          await writeCreationArtifact(
            context,
            { ...call, name: SAVE_ARTIFACT_TOOL, arguments: { kind: "image", handle, title } },
            context.execution(call).generation,
            false,
            { kinds, externalVideo: false, needsIllustrations: false },
            options,
          );
        },
        definitions:
          task.kind === "document"
            ? context.input.previousAsset
              ? [structuredClone(originalReadDefinition)]
              : []
            : [
                ...renderDefinitions,
                ...(chosenExecutor && options.mediaJobs ? [structuredClone(mediaJobStatusDefinition)] : []),
                ...(options.generated && context.readNativeFile ? [structuredClone(importDefinition)] : []),
                structuredClone(originalReadDefinition),
                ...generators
                  .filter((g) => task.kind === "auto" || task.kind === g.kind)
                  .map((g) => structuredClone(g.definition)),
              ],
        async call(value) {
          const call = structuredClone(value);
          const bound = context.execution(call);
          let mediaJobId: string | undefined;
          context.signal.throwIfAborted();
          try {
            if (call.name === MEDIA_JOB_STATUS_TOOL) {
              await context.assert(call);
              if (!chosenExecutor || !options.mediaJobs) throw new CreationError("unavailable");
              const args = creationRecord(call.arguments, ["jobId"]);
              const jobId = creationDigest(args.jobId);
              const state = await options.mediaJobs.status({ ...mediaScope, binding: chosenExecutor }, jobId);
              await context.active(call);
              return { success: true, text: stableJson({ jobId, state }) };
            }
            if (call.name === SAVE_ARTIFACT_TOOL || call.name === IMPORT_ARTIFACT_TOOL)
              return await writeCreationArtifact(
                context,
                call,
                bound.generation,
                call.name === IMPORT_ARTIFACT_TOOL,
                {
                  kinds,
                  externalVideo: !!externalVideo,
                  needsIllustrations,
                },
                options,
              );
            return await creationRenderSlots.run(context.signal, async () => {
              if (call.name === ORIGINAL_READ_TOOL) {
                await context.assert(call);
                const result = await sources.read(call.arguments);
                await context.active(call);
                return result;
              }
              const generator = generators.find((g) => g.definition.name === call.name);
              if (generator)
                return renderCreationArtifact(
                  context,
                  call,
                  generator,
                  {
                    externalVideo: externalVideo && { ...mediaScope, binding: externalVideo },
                    needsIllustrations,
                    sources,
                    reportJob: (jobId) => {
                      mediaJobId = jobId;
                    },
                  },
                  options,
                );
              if (call.name !== RENDER_IMAGE_TOOL) throw new CreationError("invalidInput");
              const rendered = await renderCreationImage(
                context,
                call,
                {
                  primary: usesPrimaryRenderer,
                  explicitNative,
                  application: applicationImage,
                  executor: externalImage && { ...mediaScope, binding: externalImage },
                  nativeImage,
                  reportJob: (jobId) => (mediaJobId = jobId),
                },
                options,
              );
              if (task.kind === "image" && explicitNative && applicationImage && rendered.success) {
                originals.set(creationDigest(JSON.parse(rendered.text).handle), call);
              }
              return rendered;
            });
          } catch (error) {
            if (error instanceof ImageCapacityRejected && task.kind === "image" && !originals.size)
              context.imageCapacityExhausted?.();
            return creationToolFailure(error, {
              imageTool:
                call.name === RENDER_IMAGE_TOOL
                  ? "render"
                  : call.name === SAVE_ARTIFACT_TOOL && task.kind === "image"
                    ? "save"
                    : undefined,
              importing: call.name === IMPORT_ARTIFACT_TOOL,
              mediaJobId,
            });
          }
        },
      };
    },
  };
}

function imageCapabilities(options: Parameters<typeof creationImageTools>[0]) {
  const capabilities = (owner: string, runtime: HarnessRuntimeView, model?: string) => {
    const probe = async () => {
      if (isPrimaryRuntime(runtime)) return options.available();
      const plugin = await options.applicationImages?.creationImage?.(owner, runtime.id);
      return plugin?.version ? plugin.version(model || runtime.defaultModel || undefined) : false;
    };
    return options.applicationImages?.creationCapabilities
      ? options.applicationImages.creationCapabilities(runtime, probe, model)
      : harnessCreationCapabilities(runtime, probe, model);
  };
  async function nativeImage(owner: string, runtimeId: string, model: string) {
    try {
      const runtime = await options.applicationImages?.discover?.(owner, runtimeId, "creation");
      return !!runtime && (await capabilities(owner, runtime, model)).nativeImage;
    } catch {
      return false;
    }
  }
  return { capabilities, nativeImage };
}

async function availableKinds(options: Parameters<typeof creationImageTools>[0]) {
  const installedGenerators = options.generators ?? [];
  const [image, available] = await Promise.all([
    !!options.mediaJobs || options.applicationImages?.hasCreationImage?.() || options.available().catch(() => false),
    Promise.all(
      installedGenerators.map(async (g) => (!g.available || (await g.available().catch(() => false)) ? [g.kind] : [])),
    ),
  ]);
  return [
    ...new Set([
      ...(image ? ["image" as const] : []),
      ...available.flat(),
      ...(options.mediaJobs ? ["video" as const] : []),
    ]),
  ];
}
