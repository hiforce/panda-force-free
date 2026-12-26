import { LEGACY_RUNTIME_ID } from "../../../../shared/harness/descriptor.js";
import sharp from "sharp";
import { stableJson } from "../../../../shared/stable-json.js";
import type { ApplicationToolCall, ApplicationToolResult } from "../../../../shared/engine/application-tools.js";
import { setTimeout as delay } from "node:timers/promises";
import {
  ImageCapacityRejected,
  type ApplicationImageRenderer,
} from "../../../engines/application-tools/runtime-port.js";
import { CreationError } from "../../contracts.js";
import { creationPrompt } from "../../input-values.js";
import { MediaExecutorError } from "../../media-executors/contracts.js";
import type { CreationRenderContext } from "../../runtime/rendering.js";
import { creationText, creationRecord } from "../../validation.js";
import type { CreationMediaJobs, MediaJobScope } from "../media-executors/jobs.js";
import {
  ImageArgumentError,
  ImageRenderError,
  type ImageRenderIntent,
  type ImageRenderRequest,
} from "./image-contracts.js";
import { imageAttempts, imageRenderIntent, type ImageRenderJournal } from "./image-journal.js";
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
  let output;
  for (const attempt of imageAttempts) {
    signal.throwIfAborted();
    if ((await journal.read(intent, attempt.refusal)) === renderer.provider) continue;
    if (attempt.delay) await delay(attempt.delay, undefined, { signal });
    await authorize();
    signal.throwIfAborted();
    if (!(await journal.insert(intent, attempt.dispatch, { provider: renderer.provider }))) {
      const existing = await journal.receipt(intent);
      if (existing) return existing;
      throw new ImageRenderError("uncertain");
    }
    await authorize();
    signal.throwIfAborted();
    try {
      output = await renderer.render(
        intent.prompt,
        images.map((bytes, i) => ({ bytes, mime: intent.inputs[i]!.mime })),
        signal,
        intent.profile.model,
      );
      break;
    } catch (error) {
      if (!(error instanceof ImageCapacityRejected)) throw new ImageRenderError("unavailable");
      await journal.insert(intent, attempt.refusal, renderer.provider);
    }
  }
  if (!output) throw new ImageCapacityRejected();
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

export const imageFields = ["slot", "prompt", "aspectRatio", "title", "materialIds", "previousImage"] as const;

// Normalize before journal identity is computed. Never allocate a new slot on a retry.
export function imageArguments(value: unknown) {
  let args;
  try {
    args = creationRecord(value, imageFields);
  } catch {
    throw new ImageArgumentError(
      'Use {"slot":1,"prompt":"..."} with optional aspectRatio, title, materialIds or previousImage only. The application supplies the model and executor.',
    );
  }
  const raw = args.slot === undefined ? 1 : args.slot;
  const slot =
    typeof raw === "string" ? Number(/^(?:[a-zA-Z0-9][a-zA-Z0-9_-]{0,125}[-_])?([1-8])$/.exec(raw.trim())?.[1]) : raw;
  if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 1 || slot > 8)
    throw new ImageArgumentError("Use an integer slot from 1 to 8. Omit slot for the first image.");
  if (args.title !== undefined) {
    try {
      creationText(args.title, 200);
    } catch {
      throw new ImageArgumentError("Omit title or use a single line of 1–200 characters.");
    }
  }
  const ratio = args.aspectRatio;
  if (ratio !== undefined && (typeof ratio !== "string" || !/^[1-9]\d{0,3}:[1-9]\d{0,3}$/.test(ratio)))
    throw new ImageArgumentError('Use aspectRatio like "16:9" or omit it.');
  try {
    const prompt = creationPrompt(args.prompt);
    return { ...args, slot, prompt: ratio ? creationPrompt(prompt + "\nAspect ratio: " + ratio + ".") : prompt };
  } catch {
    throw new ImageArgumentError(
      "Provide a nonempty prompt, at most 65536 UTF-8 bytes including any aspect ratio instruction.",
    );
  }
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
  const args = imageArguments(call.arguments);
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
    slot: args.slot,
    prompt: args.prompt,
    profile:
      source.primary && profile.media
        ? { id: LEGACY_RUNTIME_ID, engineId: LEGACY_RUNTIME_ID, ...profile.media }
        : profile,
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
      !(await source.nativeImage(task.owner, profile.runtimeId ?? LEGACY_RUNTIME_ID, profile.model)))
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
