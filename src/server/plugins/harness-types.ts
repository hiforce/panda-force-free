import {
  HarnessError,
  isHarnessKind,
  parseHarnessProviderDescriptor,
  type HarnessConnectionSource,
  type HarnessProviderDescriptor,
} from "../../shared/harness/contracts.js";
import { systemPluginCatalog, type SystemPluginCatalog } from "./system-catalog.js";

export function installedHarnessType(
  kind: unknown,
  source?: HarnessConnectionSource,
  catalog: SystemPluginCatalog = systemPluginCatalog(),
): HarnessProviderDescriptor {
  if (!isHarnessKind(kind)) throw new HarnessError("invalidInput");
  let plugin;
  try {
    plugin = catalog.require("harness", kind);
  } catch {
    throw new HarnessError("invalidInput");
  }
  const descriptor = parseHarnessProviderDescriptor(plugin);
  if (!descriptor || (source && !descriptor.sources.includes(source))) throw new HarnessError("invalidInput");
  return descriptor;
}

export function installedHarnessTypes(
  catalog: SystemPluginCatalog = systemPluginCatalog(),
): HarnessProviderDescriptor[] {
  return catalog.list("harness").map((entry) => installedHarnessType(entry.typeId, undefined, catalog));
}
