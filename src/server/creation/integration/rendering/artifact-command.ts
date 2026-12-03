import type {
  ApplicationToolCall,
  ApplicationToolDefinition,
  ApplicationToolResult,
} from "../../../../shared/engine/application-tools.js";
import { isRecord } from "../../../../shared/records.js";
import { stableJson } from "../../../../shared/stable-json.js";
import { CreationError } from "../../contracts.js";
import { creationPrompt } from "../../input-values.js";
import { MediaExecutorError } from "../../media-executors/contracts.js";
import type { CreationRenderContext } from "../../runtime/rendering.js";
import { creationInteger, creationRecord } from "../../validation.js";
import type { MediaJobScope } from "../media-executors/jobs.js";
import type { CreationGeneratedOriginals } from "./generated-originals.js";
import type { CreationArtifactGenerator } from "./generator-contracts.js";
import type { ImageCommandPorts } from "./image-command.js";
import { imageDigest } from "./image-result.js";
import type { CreationOriginalSources } from "./original-source.js";

type ArtifactGenerator = CreationArtifactGenerator | { kind: "video"; definition: ApplicationToolDefinition };
type ArtifactCommandPorts = Pick<ImageCommandPorts, "mediaJobs" | "journal"> & {
  generated?: CreationGeneratedOriginals;
};

interface ArtifactCommandSource {
  externalVideo?: MediaJobScope;
  needsIllustrations: boolean;
  sources: CreationOriginalSources;
  reportJob(id: string | undefined): void;
}

/** Binds generator receipts to the current task, context version, arguments and rendering slot. */
export async function renderCreationArtifact(
  context: CreationRenderContext,
  call: ApplicationToolCall,
  generator: ArtifactGenerator,
  source: ArtifactCommandSource,
  options: ArtifactCommandPorts,
): Promise<ApplicationToolResult> {
  const { task } = context;
  const { externalVideo, needsIllustrations, sources, reportJob } = source;
  let mediaJobId: string | undefined;
  const execution = await context.assert(call);
  if (!options.generated || ("available" in generator && generator.available && !(await generator.available())))
    throw new CreationError("unavailable");
  const args = creationRecord(call.arguments, Object.keys(generator.definition.inputSchema.properties as object));
  if (
    needsIllustrations &&
    generator.definition.name === "panda_slides_render" &&
    (!Array.isArray(args.pages) || !args.pages.some((page) => isRecord(page) && page.layout === "picture"))
  )
    throw new CreationError("invalidOutput");
  const videoRequest =
    externalVideo && generator.definition.name === "panda_videos_generate"
      ? {
          scope: externalVideo,
          callId: imageDigest(stableJson({ task: task.id, input: task.inputDigest, slot: args.slot })),
          prompt: creationPrompt(args.prompt),
        }
      : undefined;
  const key = await options.generated.render(
    {
      owner: task.owner,
      taskId: task.id,
      kind: generator.kind,
      contextDigest: imageDigest(
        stableJson({
          input: task.inputDigest,
          context: execution.contextVersion ?? null,
          goal: execution.goalVersion ?? null,
        }),
      ),
      slot: creationInteger(args.slot),
      signature: imageDigest(stableJson(args)),
    },
    async () => {
      if (videoRequest) {
        if (!options.mediaJobs) throw new MediaExecutorError("unavailable");
        const video = await options.mediaJobs.run(
          videoRequest.scope,
          videoRequest.callId,
          videoRequest.prompt,
          context.signal,
          () => context.active(call),
          (jobId) => {
            mediaJobId = jobId;
            reportJob(jobId);
          },
        );
        return { kind: "video", name: "generated.mp4", bytes: video.bytes };
      }
      if (!("render" in generator)) throw new CreationError("unavailable");
      return generator.render(args, {
        signal: context.signal,
        sources,
        authorize: () => context.active(call),
        image: async (handle) => (await options.journal.resolve(task.owner, task.id, handle)).receipt.bytes,
      });
    },
    () => context.active(call),
  );
  if (videoRequest && !mediaJobId) {
    mediaJobId = await options.mediaJobs?.existingId(videoRequest.scope, videoRequest.callId, videoRequest.prompt);
    reportJob(mediaJobId);
  }
  await context.active(call);
  return {
    success: true,
    text: stableJson({
      handle: key,
      kind: generator.kind,
      ...("mode" in generator && generator.mode ? { renderingMode: generator.mode } : {}),
      ...(mediaJobId ? { jobId: mediaJobId } : {}),
      saved: false,
    }),
  };
}
