import type { CreationAssetArtifact } from "../../../shared/creation/contracts.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import type { AuthoringIntegrations } from "./integrations.js";
import type { DocumentTreeIndex } from "./tree-model.js";

interface CreationHandoff {
  treeVersion(): number;
  current(): boolean;
  refresh(): Promise<unknown>;
  select(id: string): Promise<void>;
  openArtifact(artifact: CreationAssetArtifact): Promise<void>;
  create(parent: string | null): Promise<void>;
}

function documentTargets(index: DocumentTreeIndex) {
  return index.tree.nodes.map((node) => ({ id: node.documentId, title: index.path(node.documentId) }));
}

/** Owns document handoffs to feature panels and knowledge deep-link lifetime. */
export class AuthoringFeaturePanels {
  private readonly record;
  private lastRequested = "";

  constructor(
    private readonly t: Translate,
    private readonly panels: Pick<AuthoringIntegrations, "creation" | "knowledge" | "knowledgeRecord">,
    project: () => string,
  ) {
    this.record = panels.knowledgeRecord(() => {
      this.lastRequested = "";
      const url = new URL(location.href);
      if (url.pathname !== "/documents" || url.searchParams.get("project") !== project()) return;
      url.searchParams.delete("knowledge");
      history.replaceState(history.state, "", url);
    });
  }

  openCreation(projectId: string, index: DocumentTreeIndex, history: boolean, handoff: CreationHandoff) {
    return this.panels.creation.open({
      projectId,
      parentId: null,
      treeVersion: handoff.treeVersion,
      locations: [
        { id: null, label: this.t("creation.rootLocation") },
        ...documentTargets(index).map(({ id, title }) => ({ id, label: title })),
      ],
      history,
      async open(id) {
        if (!handoff.current()) return;
        await handoff.refresh();
        if (handoff.current()) await handoff.select(id);
      },
      async openArtifact(artifact) {
        if (handoff.current()) await handoff.openArtifact(artifact);
      },
      async manual(parentId) {
        if (handoff.current()) await handoff.create(parentId);
      },
    });
  }

  openKnowledge(project: string, index: DocumentTreeIndex, selected: string) {
    return this.panels.knowledge.open({
      project,
      documents: documentTargets(index),
      selected: selected ? [selected] : [],
    });
  }

  showKnowledgeRecord(project: string, id: string) {
    const request = id ? project + ":" + id : "";
    if (this.lastRequested === request) return;
    this.lastRequested = request;
    this.record.close();
    if (id) void this.record.open(project, id);
  }

  closeCreation() {
    this.panels.creation.close();
  }

  closeKnowledge() {
    this.panels.knowledge.close();
    this.record.close();
    this.lastRequested = "";
  }
}
