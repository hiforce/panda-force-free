import manifest from "../creations/manifest.json";
import type { GadgetManifest } from "../../../shared/gadget/contracts.js";
import type { ClientGadgetRegistry } from "../../../client/gadget/contracts.js";
import type { CreationActivityCapability } from "../../sdk/client/capabilities.js";

export function register(registry: ClientGadgetRegistry) {
  registry.register(manifest as GadgetManifest, {
    mount(host, context) {
      const access = context.capability<CreationActivityCapability>("panda.creations");
      return access.mount(host, context.t, Number(context.instance.config.limit));
    },
  });
}
