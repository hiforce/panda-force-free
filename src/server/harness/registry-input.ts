import { HarnessError } from "../../shared/harness/contracts.js";
import type { RuntimeSettings } from "./registry-settings.js";

export function runtimeSettingsInput(input: Record<string, unknown>, id?: string): RuntimeSettings {
  if (
    typeof input.name !== "string" ||
    typeof input.profileId !== "string" ||
    (input.modelConnectorId !== undefined &&
      (typeof input.modelConnectorId !== "string" || !/^[a-f0-9-]{36}$/.test(input.modelConnectorId))) ||
    typeof input.enabled !== "boolean" ||
    (input.botEnabled !== undefined && typeof input.botEnabled !== "boolean") ||
    (input.creationEnabled !== undefined && typeof input.creationEnabled !== "boolean") ||
    (input.creationImageUnderstanding !== undefined && typeof input.creationImageUnderstanding !== "boolean") ||
    (input.access !== "administrators" && input.access !== "members") ||
    (input.revision !== undefined && !Number.isSafeInteger(input.revision)) ||
    (input.makeDefault !== undefined && typeof input.makeDefault !== "boolean") ||
    (input.defaultModel !== null && typeof input.defaultModel !== "string") ||
    (input.defaultEffort !== null && typeof input.defaultEffort !== "string")
  )
    throw new HarnessError("invalidInput");
  return {
    id,
    revision: Number(input.revision) || 0,
    name: input.name,
    profileId: input.profileId,
    modelConnectorId: input.modelConnectorId as string | undefined,
    enabled: input.enabled,
    botEnabled: input.botEnabled,
    creationEnabled: input.creationEnabled,
    creationImageUnderstanding: input.creationImageUnderstanding,
    access: input.access,
    defaultModel: input.defaultModel,
    defaultEffort: input.defaultEffort,
    makeDefault: input.makeDefault === true,
  };
}
