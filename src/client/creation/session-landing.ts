import type { Translate } from "../../shared/i18n/messages.js";
import { parkMessageComposer } from "../composer/message-composer-placement.js";
import { storage } from "../core/storage.js";
import { CreationDrafts } from "../creation-drafts/store.js";
import { localizeText } from "../i18n/index.js";
import type { CreationWorkspaceBridge } from "./session-port.js";
import { CreationSkillDiscovery } from "./skill-discovery.js";

/** Owns the new creation page while borrowing the shared session composer. */
export class CreationSessionLanding {
  readonly dock = document.querySelector<HTMLElement>(".composer-dock")!;
  private readonly home = document.createElement("div");
  private readonly composerHome = document.createElement("div");
  private readonly composerLabel = document.createElement("label");
  private readonly discovery: CreationSkillDiscovery;
  constructor(
    t: Translate,
    private readonly identity: string,
    private readonly bridge: Pick<CreationWorkspaceBridge, "selections" | "selectSkill" | "seedDraft">,
  ) {
    this.home.className = "creation-session-home";
    this.composerHome.className = "creation-entry-composer";
    this.composerLabel.htmlFor = "prompt";
    localizeText(this.composerLabel, "creation.startComposerLabel", {}, t);
    this.discovery = new CreationSkillDiscovery(t, bridge.selections, (selection) => {
      bridge.selectSkill(selection);
      this.discovery.update();
    });
  }
  parkComposer(root: HTMLElement) {
    // Keep the shared input connected before changing its previous discovery view.
    parkMessageComposer();
    if (!this.dock.isConnected) root.closest(".conversation-shell")!.append(this.dock);
  }
  mount(root: HTMLElement) {
    root.append(this.home);
    this.home.append(this.composerHome);
    this.composerHome.append(this.composerLabel, this.dock);
  }
  show(routeKey: string, preferenceKey: string) {
    const legacy = new CreationDrafts(this.identity, "personal").load();
    const migrationKey = preferenceKey + ":legacy-migrated";
    if (!storage.get(migrationKey)) {
      if (legacy) this.bridge.seedDraft(routeKey, legacy.prompt, legacy.selections, true);
      storage.set(migrationKey, "true");
    }
    this.discovery.show(this.home);
  }
  update() {
    this.discovery.update();
  }
  hide() {
    this.discovery.hide();
  }
}
