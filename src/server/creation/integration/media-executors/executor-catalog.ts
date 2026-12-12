import type { CreationMediaPreset } from "../../../../shared/creation/media-executors.js";
import { isRecord } from "../../../../shared/records.js";
import { MediaExecutorError, type MediaProvider } from "../../media-executors/contracts.js";
import { creationText } from "../../validation.js";
import { defaultMediaApiProtocols, mediaApiProvider, type MediaApiProtocolRegistry } from "./api-provider.js";
import { MediaCliRegistry } from "./cli-registry.js";
import { apiMediaPresets, type ApiMediaPreset } from "./presets.js";

function presetRecord(preset: ApiMediaPreset): CreationMediaPreset {
  const { id, version, name, kind, provider, transport, fixedEndpoint, models } = preset;
  return { id, version, name, kind, provider, transport, fixedEndpoint, models };
}
const presetKey = (id: string, version: number) => `${id}@${version}`;
export function normalizeBaseUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search)
      throw new MediaExecutorError("invalidInput");
    return url.href.replace(/\/$/, "");
  } catch {
    throw new MediaExecutorError("invalidInput");
  }
}

function configuredEndpoints(env: NodeJS.ProcessEnv, presets: readonly ApiMediaPreset[]) {
  const raw: unknown = JSON.parse(env.PANDA_FORCE_MEDIA_EXECUTOR_ENDPOINTS || "{}");
  if (!isRecord(raw)) throw new MediaExecutorError("invalidInput");
  const defaults = new Map(
    presets.map((preset) => [presetKey(preset.id, preset.version), new Set([normalizeBaseUrl(preset.baseUrl)])]),
  );
  for (const [id, urls] of Object.entries(raw)) {
    const matching = presets.filter((preset) => preset.id === id);
    if (!matching.length || matching.some((preset) => preset.fixedEndpoint) || !Array.isArray(urls) || urls.length > 8)
      throw new MediaExecutorError("invalidInput");
    const parsed = urls.map((value) => normalizeBaseUrl(creationText(value, 2048)));
    for (const preset of matching) {
      const endpoints = defaults.get(presetKey(preset.id, preset.version))!;
      for (const value of parsed) endpoints.add(value);
    }
  }
  return defaults;
}

/** Catalog, endpoints and provider implementations are selected by deployment configuration. */
export class MediaExecutorCatalog {
  readonly cli: MediaCliRegistry;
  readonly presets: readonly ApiMediaPreset[];
  private readonly presetsByKey: ReadonlyMap<string, ApiMediaPreset>;
  private readonly latestPresets: ReadonlyMap<string, ApiMediaPreset>;
  private readonly providers: ReadonlyMap<string, MediaProvider>;
  private readonly cliVerifiers: ReadonlyMap<string, (signal: AbortSignal) => Promise<void>>;
  private readonly endpoints: ReadonlyMap<string, ReadonlySet<string>>;

  constructor(
    root: string,
    env: NodeJS.ProcessEnv,
    send: typeof fetch,
    apiPresets: readonly ApiMediaPreset[] = apiMediaPresets,
    protocols: MediaApiProtocolRegistry = defaultMediaApiProtocols,
  ) {
    this.cli = new MediaCliRegistry(root, env);
    const cli = this.cli.packages;
    this.presets = [...apiPresets, ...cli.map(({ preset }) => preset)];
    const byKey = new Map<string, ApiMediaPreset>();
    const latest = new Map<string, ApiMediaPreset>();
    for (const preset of this.presets) {
      const key = presetKey(preset.id, preset.version);
      if (byKey.has(key)) throw new MediaExecutorError("invalidInput");
      byKey.set(key, preset);
      const existing = latest.get(preset.id);
      if (!existing || preset.version > existing.version) latest.set(preset.id, preset);
    }
    this.presetsByKey = byKey;
    this.latestPresets = latest;
    this.providers = new Map([
      ...apiPresets.map(
        (preset) => [presetKey(preset.id, preset.version), mediaApiProvider(preset, send, protocols)] as const,
      ),
      ...cli.map(({ preset, provider }) => [presetKey(preset.id, preset.version), provider] as const),
    ]);
    this.cliVerifiers = new Map(
      cli.map(({ preset, provider }) => [presetKey(preset.id, preset.version), provider.verify]),
    );
    this.endpoints = configuredEndpoints(env, this.presets);
  }

  findPreset(id: string, version?: number) {
    return version === undefined ? this.latestPresets.get(id) : this.presetsByKey.get(presetKey(id, version));
  }

  preset(id: string, version?: number) {
    const preset = this.findPreset(id, version);
    if (preset) return preset;
    if (version !== undefined && this.latestPresets.has(id)) throw new MediaExecutorError("versionUnavailable");
    throw new MediaExecutorError("notFound");
  }

  endpoint(preset: ApiMediaPreset, value: unknown) {
    const baseUrl =
      value === undefined || value === ""
        ? normalizeBaseUrl(preset.baseUrl)
        : normalizeBaseUrl(creationText(value, 2048));
    if (!this.endpoints.get(presetKey(preset.id, preset.version))?.has(baseUrl))
      throw new MediaExecutorError("invalidInput");
    return baseUrl;
  }

  acceptsEndpoint(preset: ApiMediaPreset, baseUrl: string) {
    return this.endpoints.get(presetKey(preset.id, preset.version))?.has(baseUrl) === true;
  }

  provider(preset: ApiMediaPreset): MediaProvider {
    return this.providers.get(presetKey(preset.id, preset.version))!;
  }

  projection(preset: ApiMediaPreset): CreationMediaPreset {
    return presetRecord(preset);
  }

  async visible() {
    const signal = AbortSignal.timeout(5000);
    const presets = await Promise.all(
      [...this.latestPresets.values()].map(async (preset) => {
        try {
          if (!(await this.cli.available(preset.id, preset.version))) return null;
          await this.cliVerifiers.get(presetKey(preset.id, preset.version))?.(signal);
          return presetRecord(preset);
        } catch {
          return null;
        }
      }),
    );
    return presets.filter((preset) => preset !== null);
  }
}
