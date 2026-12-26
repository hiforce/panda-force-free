import { isHarnessPermissionMode, type HarnessCapabilities, type HarnessPermissionMode } from "./contracts.js";

type Modes = Pick<HarnessCapabilities, "permissionModes"> | null | undefined;

export function offeredPermissionModes(capabilities: Modes) {
  const modes = capabilities?.permissionModes;
  return Array.isArray(modes) ? [...new Set(modes.filter(isHarnessPermissionMode))] : [];
}

// Ask is the safe server default even before discovery. Only display advertised options.
export function supportsPermission(capabilities: Modes, mode: HarnessPermissionMode) {
  return mode === "ask" || offeredPermissionModes(capabilities).includes(mode);
}

export function supportsImageInput(
  capabilities: Pick<HarnessCapabilities, "imageInput"> | null,
  model?: { imageInput?: boolean },
) {
  return capabilities?.imageInput === true && model?.imageInput !== false;
}
