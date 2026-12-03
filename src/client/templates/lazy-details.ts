import { isModuleNetworkError } from "../core/module-network-error.js";
import { LazyRuntime } from "../core/lazy-runtime.js";

const runtime = new LazyRuntime<typeof import("./details-runtime.js")>({
  prime: async () => {},
  isTransferFailure: isModuleNetworkError,
  evaluate: (entry) => (entry ? import("/template-details.bundle.js?retry=1") : import("/template-details.bundle.js")),
});
/** The small read-only adapter module is independent of authoring and import runtimes. */
export const loadTemplateDetails = () => runtime.load();
