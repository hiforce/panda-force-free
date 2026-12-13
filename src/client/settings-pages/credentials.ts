import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { createProviderCredentialSettings } from "../executors/executor-credentials.js";
import { createConnectorWorkspace } from "../workspace-tools/connector-workspace.js";
import { createRemoteWorkspace } from "../workspace-tools/remote-workspace.js";
import { createStorageWorkspace } from "../workspace-tools/storage-workspace.js";

type CredentialPanel = {
  id: string;
  title: MessageId;
  scope: "personal" | "administrator";
  mount(t: Translate, host: HTMLElement, add: HTMLButtonElement): () => void;
};

/** The shell owns navigation and teardown. Each provider owns its forms, permissions and encrypted records. */
const panels: readonly CredentialPanel[] = [
  {
    id: "personal",
    title: "connectors.personalKeys",
    scope: "personal",
    mount(t, host, add) {
      const view = createProviderCredentialSettings(t);
      add.hidden = false;
      view.show(host, add);
      return () => view.hide();
    },
  },
  ...(["project-git-checkout", "model-api"] as const).map((capability): CredentialPanel => ({
    id: capability === "model-api" ? "model" : "git",
    title: capability === "model-api" ? "connectors.modelKeys" : "connectors.gitKeys",
    scope: "administrator",
    mount(t, host) {
      const view = createConnectorWorkspace(t, capability);
      view.show(host);
      return () => view.hide();
    },
  })),
  ...(
    [
      ["storage", "connectors.storageKeys", createStorageWorkspace],
      ["ssh", "connectors.sshKeys", createRemoteWorkspace],
    ] as const
  ).map(([id, title, create]): CredentialPanel => ({
    id,
    title,
    scope: "administrator",
    mount(t, host) {
      const view = create(t);
      view.show(host, new URL(location.pathname, location.origin));
      return () => view.hide();
    },
  })),
];
export function createCredentialSettings(t: Translate, registry = panels) {
  if (
    new Set(registry.map((panel) => panel.id)).size !== registry.length ||
    registry.some((panel) => !/^[a-z][a-z0-9-]*$/.test(panel.id))
  )
    throw Error("Invalid credential panel");
  let release: (() => void) | undefined;
  function hide() {
    release?.();
    release = undefined;
  }
  function show(host: HTMLElement) {
    hide();
    const add = host.parentElement!.querySelector<HTMLButtonElement>("[data-credential-add]")!;
    const available = registry.filter(
      (panel) => panel.scope === "personal" || globalThis.__pandaForceIdentity?.role !== "member",
    );
    setMessageHtml(
      host,
      `<div class="resource-project-tabs" data-credential-categories>${available.map(({ id, title }) => `<button type="button" data-credential-kind="${id}">${messageHtml(title, {}, t)}</button>`).join("")}</div><div data-credential-content></div>`,
    );
    const body = host.querySelector<HTMLElement>("[data-credential-content]")!;
    const buttons = Array.from(host.querySelectorAll<HTMLButtonElement>("[data-credential-kind]"));
    let current: CredentialPanel | undefined, dispose: (() => void) | undefined;
    function switchTo(panel: CredentialPanel) {
      if (current === panel) return;
      dispose?.();
      add.hidden = true;
      body.replaceChildren();
      current = panel;
      for (const button of buttons) {
        const active = button.dataset.credentialKind === panel.id;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      }
      dispose = panel.mount(t, body, add);
    }
    available.forEach((panel, index) => {
      buttons[index]!.onclick = () => {
        switchTo(panel);
        if (location.pathname === "/settings/credentials")
          history.replaceState(history.state, "", location.pathname + (panel.id === "personal" ? "" : "#" + panel.id));
      };
    });
    release = () => {
      dispose?.();
      add.hidden = false;
      for (const button of buttons) button.onclick = null;
    };
    const initial = available.find((panel) => panel.id === location.hash.slice(1)) ?? available[0];
    if (initial) switchTo(initial);
  }
  return { show, hide };
}
