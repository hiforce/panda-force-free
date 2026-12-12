import type { MediaProvider } from "../../media-executors/contracts.js";
import { MediaApiProtocolRegistry, type ApiMediaPreset, type MediaApiProtocol } from "./api-protocols/contracts.js";
import { defaultMediaApiProtocols } from "./api-protocols/index.js";

export { MediaApiProtocolRegistry, defaultMediaApiProtocols, type MediaApiProtocol };

export function mediaApiProvider(
  preset: ApiMediaPreset,
  send: typeof fetch = fetch,
  protocols: MediaApiProtocolRegistry = defaultMediaApiProtocols,
): MediaProvider {
  return protocols.create(preset, send);
}
