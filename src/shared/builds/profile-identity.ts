import type { ProfilePackageIdentity } from "../build-protocol/theme.js";
import { isExtensionId, isExtensionRecord, isExtensionVersion } from "../packages/extension-identity.js";
import { BuildThemeError } from "./theme-errors.js";

export function profilePackageIdentity(value: unknown): ProfilePackageIdentity {
  try {
    if (
      !isExtensionRecord(value, ["id", "version", "digest"]) ||
      !isExtensionId(value.id) ||
      !isExtensionVersion(value.version) ||
      typeof value.digest !== "string" ||
      !/^[a-f0-9]{64}$/.test(value.digest)
    )
      throw new BuildThemeError("invalidTheme");
    return { id: value.id, version: value.version, digest: value.digest };
  } catch {
    throw new BuildThemeError("invalidTheme");
  }
}
