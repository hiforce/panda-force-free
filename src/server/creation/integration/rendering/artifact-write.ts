import { NativePresentation } from "../../../slides/office/package.js";
import type { NativeSlideShape } from "../../../../shared/slides/contracts.js";
import { creativeKindMatchesName } from "../../../../shared/creative/file-types.js";
import { stableJson } from "../../../../shared/stable-json.js";
import type { ApplicationToolCall, ApplicationToolResult } from "../../../../shared/engine/application-tools.js";
import type { CreationRenderContext } from "../../runtime/rendering.js";
import type { CreationOutputs } from "../../outputs.js";
import type { CreationOutputTasks } from "../../ports.js";
import { CreationError } from "../../contracts.js";
import { creationDigest, creationRecord, creationText } from "../../validation.js";
import { renderedCreationOutput } from "../typed-output.js";
import type { CreationGeneratedOriginals, GeneratedKind } from "./generated-originals.js";
import { imageDigest } from "./image-result.js";

export const nativeArtifactKinds = ["image", "slides", "video", "web"] as const;

function hasIllustration(shapes: readonly NativeSlideShape[]): boolean {
  return shapes.some((shape) => shape.kind === "picture" || hasIllustration(shape.children));
}

/** Save a rendered handle or preserve an authorized native original under the same execution fence. */
export async function writeCreationArtifact(
  context: CreationRenderContext,
  call: ApplicationToolCall,
  generation: number,
  importing: boolean,
  policy: { kinds: readonly string[]; externalVideo: boolean; needsIllustrations: boolean },
  options: {
    outputs: Pick<CreationOutputs, "invoke">;
    tasks: Pick<CreationOutputTasks, "get">;
    generated?: CreationGeneratedOriginals;
  },
): Promise<ApplicationToolResult> {
  const task = context.task;
  const current = await options.tasks.get(task.owner, task.id);
  if (current.generation !== generation) throw new CreationError("leaseLost");
  if (current.artifact) return { success: true, text: stableJson(current.artifact) };
  const execution = await context.assert(call),
    args = creationRecord(call.arguments, ["kind", importing ? "filename" : "handle", "title"]),
    title = creationText(args.title, 200),
    kind = (args.kind === undefined && !importing && task.kind === "image" ? "image" : args.kind) as
      "image" | GeneratedKind;
  if (task.kind !== "auto" && task.kind !== kind) throw new CreationError("invalidOutput");
  if (context.input.mediaPolicy && !context.input.media && (kind === "slides" || kind === "image"))
    return {
      success: false,
      text: stableJson({
        error: "unavailable",
        saved: false,
        action: "Ask the user to select the image or presentation output and an image executor before continuing.",
      }),
    };
  let handle: string;
  if (importing) {
    if (
      (context.input.media?.kind === "image" && (kind === "image" || kind === "slides")) ||
      (policy.externalVideo && kind === "video")
    )
      throw new CreationError("invalidOutput");
    const name = creationText(args.filename, 200);
    if (
      !options.generated ||
      !context.readNativeFile ||
      !nativeArtifactKinds.includes(kind) ||
      !creativeKindMatchesName(kind, name)
    )
      throw new CreationError("invalidInput");
    const bytes = await context.readNativeFile(name).catch(() => {
      throw new CreationError("invalidOutput");
    });
    const signature = imageDigest(stableJson({ name, digest: imageDigest(bytes) }));
    handle = await options.generated.render(
      {
        owner: task.owner,
        taskId: task.id,
        kind,
        slot: 1,
        signature,
        contextDigest: imageDigest(
          stableJson({ purpose: "native-creation-output", input: task.inputDigest, signature }),
        ),
      },
      async () => ({ kind, name, bytes }),
      () => context.active(call),
    );
  } else {
    if (!policy.kinds.includes(String(kind))) throw new CreationError("invalidOutput");
    handle = creationDigest(args.handle);
  }
  if (policy.needsIllustrations) {
    if (importing && !context.input.previousAsset) throw new CreationError("invalidOutput");
    const original = await options.generated?.resolve(task.owner, task.id, "slides", handle);
    if (!original) throw new CreationError("invalidOutput");
    const presentation = await NativePresentation.open(original.bytes, original.source.name);
    if (!presentation.index.slides.some((entry) => hasIllustration(presentation.part(entry.path).shapes)))
      return {
        success: false,
        text: stableJson({
          error: "invalidOutput",
          saved: false,
          action: "Generate and embed a picture before saving the presentation.",
        }),
      };
  }
  const saved = await options.outputs.invoke(
    execution,
    renderedCreationOutput({
      owner: task.owner,
      taskId: task.id,
      kind,
      handle,
      title,
      ...(importing ? { origin: "native" } : {}),
    }),
  );
  if (!saved.artifact) throw new CreationError("unavailable");
  return { success: true, text: stableJson(saved.artifact) };
}
