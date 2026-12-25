import type { ApplicationToolResult } from "../../../../shared/engine/application-tools.js";
import { OfficePresentationError } from "../../../../shared/slides/contracts.js";
import { ImageCapacityRejected } from "../../../engines/application-tools/runtime-port.js";
import { stableJson } from "../../../../shared/stable-json.js";
import { DocumentError } from "../../../documents/errors.js";
import { CreationError } from "../../contracts.js";
import { MediaExecutorError } from "../../media-executors/contracts.js";
import { CreationCandidateChanged } from "./generated-originals.js";
import { ImageArgumentError, ImageRenderError } from "./image-contracts.js";
import { CreationOriginalError } from "./original-source.js";
import { RenderingBusyError } from "./slots.js";

export function creationToolFailure(
  error: unknown,
  { importing, mediaJobId, imageTool }: { importing: boolean; mediaJobId?: string; imageTool?: "render" | "save" },
): ApplicationToolResult {
  if (error instanceof ImageCapacityRejected)
    return {
      success: false,
      text: stableJson({
        error: "capacityUnavailable",
        saved: false,
        action:
          "The image service rejected all three attempts due to insufficient capacity (HTTP 503). No image was produced. Report this temporary issue once. Do not ask repeated questions, switch providers or start another generation. Only on a later user retry use an unused slot with the same prompt.",
      }),
    };
  if (imageTool === "render" && error instanceof ImageRenderError && error.code === "uncertain")
    return {
      success: false,
      text: stableJson({
        error: error.code,
        saved: false,
        action:
          "No receipt is available. The same slot only checks for the original result. Do not loop or automatically generate again. If the user already explicitly requested a fresh generation after being told the outcome was uncertain, use an unused slot once.",
      }),
    };
  if (error instanceof ImageArgumentError)
    return { success: false, text: stableJson({ error: error.code, saved: false, action: error.action }) };
  if (imageTool && (error instanceof CreationError || error instanceof ImageRenderError)) {
    const action =
      error.code === "invalidInput" || error.code === "invalidOutput"
        ? imageTool === "save"
          ? 'Retry panda_artifacts_save with the returned handle, kind "image" and a title of 1–200 characters. Do not generate again.'
          : 'Use {"slot":1,"prompt":"..."}. Only include authorized materialIds or previousImage when this renderer supports references.'
        : error instanceof ImageRenderError && error.code === "conflict"
          ? "This slot already has different input. Keep the original arguments for retries. Only choose another slot for a new image."
          : error.code === "unavailable" || error.code === "uncertain" || error.code === "invalidResult"
            ? "Image operation did not confirm success. Keep the same slot and input for recovery. Do not switch providers or start another generation without confirmation."
            : undefined;
    if (action) return { success: false, text: stableJson({ error: error.code, saved: false, action }) };
  }
  if (error instanceof MediaExecutorError)
    return {
      success: false,
      text: stableJson({ error: error.code, saved: false, ...(mediaJobId ? { jobId: mediaJobId } : {}) }),
    };
  if (error instanceof OfficePresentationError)
    return {
      success: false,
      text: stableJson({
        error: "unsupportedSource",
        saved: false,
        action:
          "The supplied presentation or native edit cannot be processed safely by this renderer. Explain the actual limitation; request a supported original or explicit permission to redesign it instead. Do not claim the edit was saved.",
      }),
    };
  if (error instanceof CreationCandidateChanged)
    return {
      success: false,
      text: stableJson({
        error: "candidateChanged",
        saved: false,
        action:
          "This slot already belongs to different rendering input. Reconcile it with the original unchanged arguments, or choose an unused slot for the corrected or revised candidate.",
      }),
    };
  if (error instanceof CreationOriginalError)
    return {
      success: false,
      text: stableJson({
        error: error.code,
        saved: false,
        action:
          error.code === "originalNotRead"
            ? "Read the authorized original using panda_creation_original_read, following every nextOffset for each page to edit. Use only returned sourceId and slot references, then retry the same rendering input."
            : "This original type cannot be edited by this tool. Do not claim a finished edit or substitute a planning document.",
      }),
    };
  if (error instanceof RenderingBusyError)
    return {
      success: false,
      text: stableJson({
        error: "busy",
        retryable: true,
        action:
          "Retry the same slot and unchanged input after the active render finishes. No primary artifact has been saved.",
      }),
    };
  if (error instanceof DocumentError && importing)
    return {
      success: false,
      text: stableJson({
        error: "invalidOutput",
        saved: false,
        action:
          "Use a valid finished file with the expected format. Only an original file in this run's workspace can be saved.",
      }),
    };
  if (error instanceof CreationError && error.code === "conflict")
    return {
      success: false,
      text: stableJson({
        error: "contextChanged",
        retryable: true,
        action: "Read all panda_creation_context pages, apply current updates and goal, then retry the chosen output.",
      }),
    };
  if (
    error instanceof ImageRenderError ||
    (error instanceof CreationError &&
      ["invalidInput", "invalidOutput", "notFound", "unavailable"].includes(error.code))
  )
    return {
      success: false,
      text: stableJson({
        error: error.code,
        saved: false,
        action:
          "No artifact has been saved. Follow the renderer schema and reduce dense slide or scene text after invalidInput. Use an unused slot for corrected rendering input. For an uncertain result keep the original slot and unchanged arguments to reconcile it. Never substitute a planning document for the requested finished artifact.",
      }),
    };
  throw error;
}
