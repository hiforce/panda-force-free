import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { botTaskAction, botReviewProposal } from "../../shared/bots/actions.js";
import type { BotDecision, BotTask, BotReview } from "../../shared/bots/contracts.js";
import type { ApplicationToolCall, ApplicationToolResult } from "../../shared/engine/application-tools.js";
import { isRecord } from "../../shared/records.js";
import type { botRequest } from "./network.js";

export type BotImageReader = (url: string, signal: AbortSignal) => ReturnType<typeof botRequest>;
type Decision = { decision: BotDecision; reason: string; review?: BotReview };

/** Model tools can inspect the current task and submit a decision. The worker authorizes and executes callbacks. */
export function createBotDecisionTools(
  task: BotTask,
  decisions: readonly string[],
  signal: AbortSignal,
  assertLease: () => Promise<void>,
  readImage: BotImageReader,
  event: (kind: "images_failed" | "images", message: string) => void | Promise<void>,
) {
  let decision: Decision | null = null;
  let inspectedImages = false;
  let imageVerificationBlocked = false;
  let checkingImages: Promise<ApplicationToolResult> | undefined;

  async function images(): Promise<ApplicationToolResult> {
    await assertLease();
    const prepared: string[] = [];
    inspectedImages = false;
    try {
      for (const url of task.input.input.images) {
        const response = await readImage(url, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
        if (response.status !== 200 || !/^image\/(png|jpeg|webp)(?:;|$)/i.test(response.type))
          throw new Error("Invalid image");
        const bytes = await sharp(response.body, { limitInputPixels: 25000000 })
          .rotate()
          .resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 85 })
          .toBuffer();
        prepared.push("data:image/jpeg;base64," + bytes.toString("base64"));
      }
    } catch {
      await assertLease();
      imageVerificationBlocked = true;
      await event("images_failed", "imageConfirmationUnavailable");
      return {
        success: false,
        text: "One or more task images could not be downloaded or decoded. Visual verification could not be completed. Do not claim that the unavailable visual evidence was verified or use it to justify a task action. Choose review with task-specific options to retry images or provide corrected images.",
      };
    }
    await assertLease();
    inspectedImages = prepared.length > 0;
    imageVerificationBlocked = !inspectedImages;
    if (!inspectedImages)
      return {
        success: false,
        text: "No images were supplied. If visual evidence is needed to resolve doubt, choose review rather than inventing image content.",
      };
    await event("images", "");
    return { success: true, text: "Current task images", images: prepared };
  }

  return {
    result: () => ({ decision, imageVerificationBlocked }),
    async call(call: ApplicationToolCall): Promise<ApplicationToolResult> {
      const fields = call.arguments;
      if (
        call.sessionId !== task.sessionId ||
        call.runId !== task.runId ||
        !isRecord(fields) ||
        fields.taskId !== task.id
      )
        throw new Error("Invalid task correlation");
      if (call.name === "panda_bot_images") {
        if (decision) throw new Error("Decision already submitted");
        return (checkingImages ??= images().finally(() => {
          checkingImages = undefined;
        }));
      }
      await assertLease();
      if (call.name !== "panda_bot_decide") throw new Error("Invalid decision");
      // A new check can be admitted while the decision is awaiting lease renewal.
      while (checkingImages) {
        await checkingImages;
        await assertLease();
      }
      const next = String(fields.decision);
      const reason = fields.reason;
      if (
        decision ||
        !decisions.includes(next) ||
        Object.keys(fields).some(
          (key) => !["taskId", "decision", "reason", "review", "imageObservations"].includes(key),
        ) ||
        typeof reason !== "string" ||
        !reason.trim() ||
        reason.length > 4000
      )
        throw new Error("Invalid decision");
      const observations = fields.imageObservations;
      if (
        observations !== undefined &&
        (typeof observations !== "string" || !observations.trim() || observations.length > 2000)
      )
        throw new Error("Invalid image observations");
      if (imageVerificationBlocked && botTaskAction(task, next)?.callback)
        return {
          success: false,
          text: "You requested secondary image verification, but it failed. Do not ignore the missing evidence or perform this external action. Choose review with options to retry or provide clearer evidence.",
        };
      if (inspectedImages)
        task.imageEvidence = {
          images: [...task.input.input.images],
          observations: (typeof observations === "string" ? observations : reason).trim().slice(0, 2000),
          verifiedAt: Date.now(),
        };
      if (fields.decision !== "review" && fields.review !== undefined) throw new Error("Unexpected review");
      decision = {
        decision: next,
        reason,
        ...(fields.decision === "review"
          ? { review: { id: randomUUID(), ...botReviewProposal(fields.review, task) } }
          : {}),
      };
      return { success: true, text: "Decision recorded. End this turn." };
    },
  };
}
