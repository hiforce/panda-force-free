import type { GadgetPresentation } from "../../../gadget/sdk/client/capabilities.js";
import { creativeAssetsApi } from "../../creative/assets-api.js";
import { createLatestRequestGate } from "../../core/request-generation.js";
import { DocumentApiError } from "../../documents/api.js";
import { documentTreeApi } from "../../documents/authoring/tree-api.js";
import type { CreationDrafts } from "../../creation-drafts/store.js";
import { LazyDocumentCreationPanel } from "../lazy-panel.js";

interface DocumentComposerSubmission {
  project: string;
  title(): string;
  presentation(): GadgetPresentation;
  active(): boolean;
  closed(): void;
  open(id: string): Promise<void>;
  store: CreationDrafts;
  prompt: string;
}

export function createComposerDocumentSubmission(initial: GadgetPresentation, identity: string, signal: AbortSignal) {
  const panel = new LazyDocumentCreationPanel(initial.t, identity);
  const preparationRequests = createLatestRequestGate();
  async function submit(input: DocumentComposerSubmission) {
    const { project } = input;
    const request = preparationRequests.next();
    const preparation = new AbortController();
    const preparing = panel.prepare(() => preparation.abort());
    try {
      const deadline = AbortSignal.any([signal, preparation.signal, AbortSignal.timeout(15000)]);
      const [tree, capability] = await Promise.all([
        documentTreeApi.read(project, deadline),
        creativeAssetsApi.capabilities(project, deadline),
      ]);
      if (!preparationRequests.isCurrent(request) || !input.active() || !preparing()) return;
      if (!capability.contribute || capability.originals === false)
        throw new DocumentApiError(403, { messageId: "gadget.destinationForbidden" });
      await panel.open({
        projectId: project,
        treeVersion: () => tree.version,
        locations: [{ id: null, label: input.title() }],
        parentId: null,
        prompt: input.prompt,
        draft: input.store,
        submitOnOpen: true,
        open: input.open,
        manual: async () => {
          const latest = await documentTreeApi.read(project);
          const { t, locale } = input.presentation();
          const result = await documentTreeApi.commit({
            id: crypto.randomUUID(),
            projectId: project,
            treeVersion: latest.version,
            intent: { kind: "create", title: t("documents.untitled"), locale, parentId: null },
          });
          await input.open(result.operation.documentId);
        },
        closed: input.closed,
      });
    } catch (error) {
      if (!preparationRequests.isCurrent(request) || preparation.signal.aborted) return;
      panel.close();
      if (input.active()) throw error;
    }
  }
  return {
    submit,
    close() {
      preparationRequests.next();
      panel.close();
    },
  };
}
