import { isModuleNetworkError } from "../core/module-network-error.js";
import type { TemplateCommandRuntime } from "./command-port.js";
import { LazyRuntime } from "../core/lazy-runtime.js";
import { prepareDocumentModule } from "../documents/module-transfer.js";
const runtime = new LazyRuntime<TemplateCommandRuntime>({
  isTransferFailure: isModuleNetworkError,
  prime: (entry) =>
    prepareDocumentModule(entry ? "/template-settings.bundle.js?retry=1" : "/template-settings.bundle.js"),
  evaluate: (entry) =>
    entry ? import("/template-settings.bundle.js?retry=1") : import("/template-settings.bundle.js"),
});
/** Import and rich preview code loads only on explicit actions. */
export const loadTemplateCommands = () => runtime.load();
