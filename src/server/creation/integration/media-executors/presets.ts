import {
  isExecutorKind,
  type CreationMediaPreset,
  type ExecutorProvider,
} from "../../../../shared/creation/media-executors.js";
import { isRecord } from "../../../../shared/records.js";
import { systemPluginCatalog, type SystemPluginDefinition } from "../../../plugins/system-catalog.js";

export interface ApiMediaPreset extends CreationMediaPreset {
  baseUrl: string;
  downloadHosts: readonly string[];
}

const providers: readonly ExecutorProvider[] = [
  "openai",
  "xai",
  "zhipu",
  "volcengine",
  "google",
  "stability",
  "black-forest-labs",
  "recraft",
  "ideogram",
  "alibaba-cloud",
  "fal",
];
function text(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= limit && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value);
}
function httpsEndpoint(value: unknown): value is string {
  if (!text(value, 2048)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  } catch {
    return false;
  }
}
function apiPreset(definition: SystemPluginDefinition): ApiMediaPreset {
  const p = definition.data;
  const allowed = ["id", "provider", "version", "name", "kind", "models", "baseUrl", "downloadHosts", "fixedEndpoint"];
  if (
    Object.keys(p).some((key) => !allowed.includes(key)) ||
    p.id !== definition.typeId ||
    p.version !== definition.revision ||
    !text(p.name, 120) ||
    !isExecutorKind(p.kind) ||
    !providers.some((provider) => provider === p.provider) ||
    !httpsEndpoint(p.baseUrl) ||
    (p.fixedEndpoint !== undefined && p.fixedEndpoint !== true) ||
    !Array.isArray(p.models) ||
    !p.models.length ||
    p.models.length > 128 ||
    !p.models.every((m) => isRecord(m) && Object.keys(m).length === 2 && text(m.id, 200) && text(m.name, 120)) ||
    new Set(p.models.map((m) => m.id)).size !== p.models.length ||
    !Array.isArray(p.downloadHosts) ||
    p.downloadHosts.length > 64 ||
    !p.downloadHosts.every((host) => typeof host === "string" && /^[a-z0-9][a-z0-9.-]{0,252}$/.test(host))
  )
    throw new Error("Invalid media executor plugin: " + definition.typeId);
  return {
    id: definition.typeId,
    version: definition.revision,
    name: p.name,
    kind: p.kind,
    provider: p.provider as ExecutorProvider,
    models: p.models,
    baseUrl: p.baseUrl,
    downloadHosts: p.downloadHosts,
    ...(p.fixedEndpoint ? { fixedEndpoint: true as const } : {}),
  };
}
export function cliExecutorDefinition(definition: SystemPluginDefinition) {
  const data = definition.data;
  if (
    definition.typeId !== "installed-cli" ||
    definition.adapterId !== "media-cli" ||
    definition.revision !== 1 ||
    !isRecord(data) ||
    data.protocol !== "panda.media-cli/v1" ||
    data.registration !== "reviewed-manifest" ||
    Object.keys(data).length !== 2
  )
    throw new Error("Invalid installed CLI executor plugin");
  return null;
}
export const apiMediaPresets: readonly ApiMediaPreset[] = systemPluginCatalog()
  .bind<ApiMediaPreset | null>(
    "executor",
    new Map<string, (definition: SystemPluginDefinition) => ApiMediaPreset | null>([
      ["media-api", apiPreset],
      ["media-cli", cliExecutorDefinition],
    ]),
    undefined,
    { includeRetained: true },
  )
  .filter((preset): preset is ApiMediaPreset => preset !== null);
