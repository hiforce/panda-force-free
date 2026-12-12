import { asyncMediaProtocols } from "./async-adapters.js";
import { MediaApiProtocolRegistry, type ApiMediaPreset, type MediaApiProtocol } from "./contracts.js";
import { syncImageProtocols } from "./image-adapters.js";
import { openaiImageProtocols } from "./openai-images.js";

export { MediaApiProtocolRegistry, type ApiMediaPreset, type MediaApiProtocol };

export const defaultMediaApiProtocols = new MediaApiProtocolRegistry([
  ...openaiImageProtocols,
  ...syncImageProtocols,
  ...asyncMediaProtocols,
]);
