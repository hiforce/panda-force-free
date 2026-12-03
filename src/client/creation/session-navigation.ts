import type { CreationArtifact, CreationTaskDetail } from "../../shared/creation/contracts.js";
import { creativeKindIcons } from "../../shared/creative/file-types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { localizeAttribute, localizeText, messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";

/** Owns the DOM for creation history navigation and controls around the shared composer. */
export class CreationSessionNavigation {
  readonly earlier = document.createElement("div");
  private readonly historyButton = document.createElement("button");
  private readonly actions = document.createElement("nav");
  private readonly updateNotice = document.createElement("div");
  private readonly openDocument: () => void;

  constructor(
    private readonly t: Translate,
    dock: HTMLElement,
    {
      openDocument,
      loadEarlier,
      useNextRound,
    }: {
      openDocument: () => void;
      loadEarlier: () => void;
      useNextRound: () => void;
    },
  ) {
    this.openDocument = openDocument;
    this.actions.className = "creation-session-actions";
    this.earlier.className = "creation-session-history";
    this.historyButton.type = "button";
    this.historyButton.className = "session-text-button";
    this.historyButton.dataset.creationEarlier = "";
    this.historyButton.onclick = () => loadEarlier();
    this.earlier.append(this.historyButton);
    this.earlier.hidden = true;
    this.updateNotice.className = "creation-update-notice";
    this.updateNotice.hidden = true;
    dock.prepend(this.updateNotice);
    const message = document.createElement("span"),
      useNext = document.createElement("button");
    message.setAttribute("role", "status");
    localizeText(message, "creation.updateClosed", {}, t);
    useNext.type = "button";
    useNext.className = "wb-button";
    localizeText(useNext, "creation.useUpdateNextRound", {}, t);
    useNext.onclick = useNextRound;
    this.updateNotice.append(message, useNext);
  }
  renderActions(
    id: string | undefined,
    task: CreationTaskDetail | undefined,
    artifact: CreationArtifact | null | undefined,
  ) {
    const openLabel = artifact && artifact.kind !== "document" ? "creative.open" : "creation.openDocument",
      parent = document.querySelector(".workspace-context-actions")!;
    if (this.actions.parentNode !== parent) parent.prepend(this.actions);
    const signature = JSON.stringify([
      id,
      task?.document || artifact,
      task?.documentStatus,
      document.documentElement.lang,
    ]);
    if (this.actions.dataset.signature === signature) return;
    this.actions.dataset.signature = signature;
    setMessageHtml(
      this.actions,
      `${id ? `<a class="icon-button" href="/create" data-creation-new>${codexIcon("plus")}</a>` : ""}
      <div class="creation-session-shortcuts">
        <a class="wb-button" href="/create?view=activity" data-creation-history ${messageAttributes("aria-label", "creation.activityTitle", {}, this.t)} ${messageAttributes("title", "creation.activityTitle", {}, this.t)}>${codexIcon("clock")}<span>${messageHtml("creation.activityTitle", {}, this.t)}</span></a>
        <a class="wb-button" href="/create?view=works" data-creation-works ${messageAttributes("aria-label", "creative.assetLibrary", {}, this.t)} ${messageAttributes("title", "creative.assetLibrary", {}, this.t)}>${codexIcon("folderOpen")}<span>${messageHtml("creative.assetLibrary", {}, this.t)}</span></a>
      </div>${task?.document || artifact ? `<button type="button" class="session-button primary" data-creation-open${task?.documentStatus === "unavailable" ? " disabled" : ""}>${codexIcon(artifact && artifact.kind !== "document" ? creativeKindIcons[artifact.kind] : "file")}<span>${messageHtml(openLabel, {}, this.t)}</span></button>` : ""}`,
    );
    localizeAttribute(
      this.actions.querySelector("[data-creation-new]"),
      "aria-label",
      "creation.newCreation",
      {},
      this.t,
    );
    localizeAttribute(this.actions.querySelector("[data-creation-open]"), "aria-label", openLabel, {}, this.t);
    this.actions.querySelector<HTMLButtonElement>("[data-creation-open]")?.addEventListener("click", this.openDocument);
  }
  renderEarlier({
    hasMore,
    reading,
    loading,
    failed,
  }: {
    hasMore: boolean;
    reading: boolean;
    loading: boolean;
    failed: boolean;
  }) {
    this.earlier.hidden = !hasMore;
    this.historyButton.disabled = loading || reading;
    localizeText(
      this.historyButton,
      loading ? "creation.loadingEarlier" : failed ? "creation.retryEarlier" : "creation.loadEarlier",
      {},
      this.t,
    );
  }
  hideEarlier() {
    this.earlier.hidden = true;
  }
  hideActions() {
    this.actions.remove();
  }
  showUpdate(visible: boolean) {
    this.updateNotice.hidden = !visible;
  }
}
