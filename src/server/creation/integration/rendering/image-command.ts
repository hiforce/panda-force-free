import sharp from "sharp";
import { stableJson } from "../../../../shared/stable-json.js";
import type { ApplicationToolCall, ApplicationToolResult } from "../../../../shared/engine/application-tools.js";
import type { ApplicationImageRenderer } from "../../../engines/application-tools/runtime-port.js";
import { CreationError } from "../../contracts.js";
import { creationPrompt } from "../../input-values.js";
import { MediaExecutorError } from "../../media-executors/contracts.js";
import type { CreationRenderContext } from "../../runtime/rendering.js";
import { creationInteger, creationRecord } from "../../validation.js";
import type { CreationMediaJobs, MediaJobScope } from "../media-executors/jobs.js";
import { ImageRenderError, type ImageRenderIntent, type ImageRenderRequest } from "./image-contracts.js";
import { imageRenderIntent, type ImageRenderJournal } from "./image-journal.js";
import { creationImageReferences } from "./image-references.js";
import { decodedImage, imageDigest } from "./image-result.js";

export type ImageCommandPorts = Parameters<typeof creationImageReferences>[3] & {
  journal: ImageRenderJournal;
  renderer: {
    render(
      request: ImageRenderRequest,
      callbacks: { signal: AbortSignal; authorize(): Promise<void> },
    ): Promise<{ bytes: Buffer; width: number; height: number; mime: string }>;
  };
  available(): Promise<boolean>;
  mediaJobs?: CreationMediaJobs;
};

interface ImageCommandSource {
  primary: boolean;
  explicitNative: boolean;
  application?: ApplicationImageRenderer;
  executor?: MediaJobScope;
  nativeImage(owner: string, runtimeId: string, model: string): Promise<boolean>;
  reportJob(jobId: string | undefined): void;
}

async function renderApplicationImage(
  journal: ImageRenderJournal,
  renderer: ApplicationImageRenderer,
  intent: ImageRenderIntent,
  images: readonly Uint8Array[],
  signal: AbortSignal,
  authorize: () => Promise<void>,
) {
  if (images.some((bytes) => bytes.length > renderer.maxReferenceBytes)) throw new ImageRenderError("invalidInput");
  await journal.insert(intent, "intent", intent);
  const saved = await journal.receipt(intent);
  if (saved) return saved;
  await authorize();
  signal.throwIfAborted();
  if (!(await journal.insert(intent, "dispatch", { provider: renderer.provider }))) {
    const existing = await journal.receipt(intent);
    if (existing) return existing;
    throw new ImageRenderError("uncertain");
  }
  await authorize();
  signal.throwIfAborted();
  const output = await renderer
    .render(
      intent.prompt,
      images.map((bytes, i) => ({ bytes, mime: intent.inputs[i]!.mime })),
      signal,
    )
    .catch(() => {
      throw new ImageRenderError("unavailable");
    });
  await authorize();
  signal.throwIfAborted();
  return journal.save(intent, output.bytes, {
    provider: renderer.provider,
    ...(output.invocationId ? { invocationId: output.invocationId } : {}),
    size: output.bytes.length,
    digest: imageDigest(output.bytes),
    ...(await decodedImage(output.bytes)),
  });
}

async function renderExecutorImage(
  options: Pick<ImageCommandPorts, "journal" | "mediaJobs">,
  scope: MediaJobScope,
  intent: ImageRenderIntent,
  signal: AbortSignal,
  authorize: () => Promise<void>,
  reportJob: ImageCommandSource["reportJob"],
) {
  await options.journal.insert(intent, "intent", intent);
  const existing = await options.journal.receipt(intent);
  if (existing) {
    reportJob(await options.mediaJobs?.existingId(scope, intent.key, intent.prompt));
    return existing;
  }
  if (!options.mediaJobs) throw new MediaExecutorError("unavailable");
  const output = await options.mediaJobs.run(scope, intent.key, intent.prompt, signal, authorize, reportJob);
  return options.journal.save(intent, output.bytes, {
    provider: "media-executor",
    ...(output.invocationId ? { invocationId: output.invocationId } : {}),
    size: output.bytes.length,
    digest: imageDigest(output.bytes),
    ...(await decodedImage(output.bytes)),
  });
}

/** Renders into the creation journal and returns an owned preview handle without publishing the original. */
export async function renderCreationImage(
  context: CreationRenderContext,
  call: ApplicationToolCall,
  source: ImageCommandSource,
  options: ImageCommandPorts,
): Promise<ApplicationToolResult> {
  const execution = await context.assert(call);
  if (
    !source.explicitNative &&
    !source.application &&
    !source.executor &&
    (!source.primary || !(await options.available()))
  )
    throw new CreationError("unavailable");

  const {
    task,
    signal,
    input: { profile },
  } = context;
  const args = creationRecord(call.arguments, ["slot", "prompt", "materialIds", "previousImage"]);
  const images = await creationImageReferences(
    context,
    args,
    source.executor ? 0 : (source.application?.maxReferences ?? 2),
    options,
  );
  const request: ImageRenderRequest = {
    owner: task.owner,
    taskId: task.id,
    contextDigest: imageDigest(
      stableJson({
        input: task.inputDigest,
        context: execution.contextVersion ?? null,
        goal: execution.goalVersion ?? null,
      }),
    ),
    slot: creationInteger(args.slot),
    prompt: creationPrompt(args.prompt),
    profile: source.primary && profile.media ? { id: "codex", engineId: "codex", ...profile.media } : profile,
    images,
  };
  const intent = await imageRenderIntent(request);
  await context.assert(call);
  const nativeReceipt = source.explicitNative ? await options.journal.receipt(intent) : null;
  if (
    source.explicitNative &&
    !nativeReceipt &&
    (!profile.model ||
      (!source.primary && !source.application) ||
      !(await source.nativeImage(task.owner, profile.runtimeId ?? "codex", profile.model)))
  )
    throw new ImageRenderError("unavailable");

  let jobId: string | undefined;
  const reportJob = (id: string | undefined) => {
    jobId = id;
    source.reportJob(id);
  };
  const authorize = () => context.active(call);
  const result =
    nativeReceipt ??
    (source.executor
      ? await renderExecutorImage(options, source.executor, intent, signal, authorize, reportJob)
      : source.application
        ? await renderApplicationImage(options.journal, source.application, intent, images, signal, authorize)
        : await options.renderer.render(request, { signal, authorize }));
  await authorize();
  const preview = await sharp(result.bytes, { limitInputPixels: 40_000_000 })
    .resize({ width: 1536, height: 1536, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 88 })
    .toBuffer();
  return {
    success: true,
    text: stableJson({
      handle: intent.key,
      kind: "image",
      width: result.width,
      height: result.height,
      ...(jobId ? { jobId } : {}),
      saved: false,
    }),
    images: ["data:image/webp;base64," + preview.toString("base64")],
  };
}
