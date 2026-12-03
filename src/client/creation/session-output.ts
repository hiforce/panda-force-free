import { creationDocumentArtifact, type CreationAssetArtifact } from "../../shared/creation/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { LazyCreativeAssetsPanel } from "../creative/assets-lazy.js";
import { creationDocumentRoute, personalCreationAssetRoute } from "./delivery-route.js";
import type { CreationSessionState } from "./session-state.js";

/** Each output is opened by its saved version and closes with the creation route. */
export class CreationSessionOutput {
  private viewer?: LazyCreativeAssetsPanel;
  constructor(
    private readonly state: CreationSessionState,
    private readonly options: { t: Translate; identity: string; navigate(path: string): void; unavailable(): void },
  ) {}

  get savedTask() {
    return (
      [...this.state.previous.values()]
        .map((value) => value.task)
        .sort((a, b) => b.createdAt - a.createdAt)
        .find((task) => task.artifact) || this.state.task
    );
  }

  openSelected() {
    if (this.state.task?.documentStatus === "unavailable") return;
    const saved = this.savedTask;
    const artifact = saved?.artifact;
    if (artifact && artifact.kind !== "document") {
      void this.openAsset(artifact);
      return;
    }
    const document = this.state.task?.document || creationDocumentArtifact(artifact);
    if (saved && document)
      this.options.navigate(
        creationDocumentRoute({
          projectId:
            document.projectId ??
            creationDocumentArtifact(saved.artifact)?.location?.projectId ??
            saved.artifact?.projectId ??
            saved.projectId,
          documentId: document.documentId,
        }),
      );
  }

  openRound(id: string) {
    const artifact = this.state.previous.get(id)?.task.artifact;
    if (!artifact) return;
    if (artifact.kind !== "document") {
      void this.openAsset(artifact);
      return;
    }
    const node = document.querySelector<HTMLElement>(
      `#conversation [data-item-id="${CSS.escape("creation-" + id + "-request")}"]`,
    );
    if (!node) return;
    node.tabIndex = -1;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "start" });
  }

  close() {
    this.viewer?.close();
  }

  private async openAsset(artifact: CreationAssetArtifact) {
    if (artifact.projectId === "personal") {
      this.options.navigate(personalCreationAssetRoute(artifact));
      return;
    }
    this.viewer ??= new LazyCreativeAssetsPanel(this.options.t, "creationArtifactViewer", this.options.identity);
    const epoch = this.state.epoch;
    try {
      await this.viewer.follow(artifact.projectId, artifact.assetId, async () => {}, artifact.version);
    } catch {
      if (epoch === this.state.epoch) this.options.unavailable();
    }
  }
}
