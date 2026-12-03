import { isModuleNetworkError } from "../core/module-network-error.js";
import { LazyRuntime } from "../core/lazy-runtime.js";
import { prepareDocumentModule } from "../documents/module-transfer.js";
import type { WritingSkillRuntime } from "./authoring-port.js";

const runtime = new LazyRuntime<WritingSkillRuntime>({
  isTransferFailure: isModuleNetworkError,
  prime: (entry) => prepareDocumentModule(entry ? "/writing-skill.bundle.js?retry=1" : "/writing-skill.bundle.js"),
  evaluate: (entry) => (entry ? import("/writing-skill.bundle.js?retry=1") : import("/writing-skill.bundle.js")),
});
export const loadWritingSkillAuthoring = () => runtime.load();

/** Intent may download the editor, but never creates a draft or evaluates the rich editor. */
export async function prepareWritingSkillEditor() {
  const module = await runtime.load();
  module.prepareWritingEditor();
}
