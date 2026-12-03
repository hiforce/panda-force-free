import type { ComposerCapability } from "../../../gadget/sdk/client/capabilities.js";
import { LazyRuntime, RuntimeLoadError } from "../../core/lazy-runtime.js";
import { isModuleNetworkError } from "../../core/module-network-error.js";
import { prepareDocumentModule } from "../../documents/module-transfer.js";
import { staticAssetUrl } from "../../core/static-assets.js";
import { CreationDrafts, type CreationDraft } from "../../creation-drafts/store.js";
import type { DocumentComposerAccess } from "./document.js";

const entries = [
  "/gadget-document.bundle.js",
  "/gadget-document.bundle.js?retry=1",
  "/gadget-document.bundle.js?retry=2",
  "/gadget-document.bundle.js?retry=3",
];
const runtime = new LazyRuntime<typeof import("./document.js")>({
  prime: (entry) => prepareDocumentModule(staticAssetUrl(entries[entry]!)),
  isTransferFailure: isModuleNetworkError,
  maxTransferRetries: 3,
  evaluate: (entry) =>
    entry === 0
      ? import("/gadget-document.bundle.js")
      : entry === 1
        ? import("/gadget-document.bundle.js?retry=1")
        : entry === 2
          ? import("/gadget-document.bundle.js?retry=2")
          : import("/gadget-document.bundle.js?retry=3"),
});

type ComposerHostOptions = Omit<DocumentComposerAccess, "project" | "drafts"> & { project(): string };

/** Owns one mount's identity and initial destination across the cold shell and optional document tools. */
export function createComposerHost(options: ComposerHostOptions): ComposerCapability {
  return {
    open() {
      const project = options.project() || "personal";
      const drafts = (scope: string) => new CreationDrafts(options.identity, scope);
      const store = drafts(project);
      const read = (): CreationDraft =>
        store.load() ?? {
          prompt: options.taskDraft(project),
          profileId: "",
          parentId: null,
          selections: [],
          pending: null,
          skillsVersion: 2,
        };
      return {
        identity: options.identity,
        project,
        projectTitle: () => options.projects().find((item) => item.id === project)?.title,
        draft() {
          const value = read();
          return { prompt: value.prompt, pending: !!value.pending, hasSkills: value.selections.length > 0 };
        },
        savePrompt(prompt) {
          const value = read();
          if (!value.pending) store.save({ ...value, prompt });
        },
        startTask: (prompt) => options.startTask(prompt, project),
        async loadTools() {
          try {
            const loaded = await runtime.load();
            return {
              mount: (root, presentation) =>
                loaded.createDocumentComposer(root, presentation, { ...options, project, drafts }),
            };
          } catch (error) {
            return { error, retryable: error instanceof RuntimeLoadError && error.retryable };
          }
        },
      };
    },
  };
}
