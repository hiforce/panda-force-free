import type { CreationMediaPreset } from "../../../../../shared/creation/media-executors.js";
import { MediaExecutorError, type MediaProvider } from "../../../media-executors/contracts.js";

export interface ApiMediaPreset extends CreationMediaPreset {
  baseUrl: string;
  downloadHosts: readonly string[];
  protocol?: string;
}

export interface MediaApiProtocol {
  readonly id: string;
  create(preset: ApiMediaPreset, send: typeof fetch): MediaProvider;
}

/** Resolves media API protocol adapters by declared protocol ID without central vendor branches. */
export class MediaApiProtocolRegistry {
  private readonly protocols: ReadonlyMap<string, MediaApiProtocol>;

  constructor(protocols: readonly MediaApiProtocol[]) {
    const entries = new Map<string, MediaApiProtocol>();
    for (const protocol of protocols) {
      if (!protocol.id || entries.has(protocol.id))
        throw new Error("Duplicate or invalid media API protocol: " + protocol.id);
      entries.set(protocol.id, protocol);
    }
    this.protocols = entries;
  }

  has(id: string): boolean {
    return this.protocols.has(id);
  }

  get(id: string): MediaApiProtocol | undefined {
    return this.protocols.get(id);
  }

  with(protocol: MediaApiProtocol): MediaApiProtocolRegistry {
    return new MediaApiProtocolRegistry([...this.protocols.values(), protocol]);
  }

  create(preset: ApiMediaPreset, send: typeof fetch = fetch): MediaProvider {
    const protocol = preset.protocol ? this.protocols.get(preset.protocol) : undefined;
    if (!protocol) throw new MediaExecutorError("invalidInput");
    const provider = protocol.create(preset, send);
    return {
      check: (connection, signal, model) => provider.check(connection, signal, model),
      async submit(connection, input, signal) {
        if (input.kind !== preset.kind || !preset.models.some((model) => model.id === input.model))
          throw new MediaExecutorError("invalidInput");
        return provider.submit(connection, input, signal);
      },
      ...(provider.poll ? { poll: (connection, taskId, signal) => provider.poll!(connection, taskId, signal) } : {}),
      ...(provider.cancel
        ? { cancel: (connection, taskId, signal) => provider.cancel!(connection, taskId, signal) }
        : {}),
    };
  }
}
