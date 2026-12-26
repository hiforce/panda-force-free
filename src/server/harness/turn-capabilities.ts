import { supportsPermission, supportsImageInput } from "../../shared/harness/capabilities.js";
import {
  HarnessPromptError,
  type HarnessCapabilities,
  type HarnessPermissionMode,
} from "../../shared/harness/contracts.js";
import { describeModels } from "./model-capabilities.js";
import type { HarnessAgentInfo, HarnessPrompt } from "./ports.js";

export function discoveredCapabilities(kind: string, info: HarnessAgentInfo) {
  return { models: describeModels(kind, info.models), capabilities: info.capabilities };
}

export function resolveTurnInfo(
  kind: string,
  info: HarnessAgentInfo,
  selection: { model?: string | null; effort?: string | null },
  mode: HarnessPermissionMode,
) {
  const { models } = discoveredCapabilities(kind, info);
  const model = models.find((m) => m.id === (selection.model || info.currentModel));
  if (
    (selection.model && !model) ||
    (selection.effort && model && !model.efforts.some((e) => e.id === selection.effort))
  )
    throw new HarnessPromptError("invalidInput", false, 400);
  if (!supportsPermission(info.capabilities, mode)) throw new HarnessPromptError("capabilityUnavailable", false, 409);
  return {
    ...info,
    models,
    capabilities: { ...info.capabilities, imageInput: supportsImageInput(info.capabilities, model) },
  };
}

export function validateTurnAttachments(
  capabilities: HarnessCapabilities | undefined,
  attachments: HarnessPrompt["attachments"],
) {
  for (const attachment of attachments)
    if (!(attachment.kind === "image" ? capabilities?.imageInput : capabilities?.fileInput))
      throw new HarnessPromptError("capabilityUnavailable", false, 409);
}
