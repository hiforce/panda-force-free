import { isLocalKeyBinding } from "../../shared/connectors/git-access.js";
import type { ConnectorCatalog, ConnectorView } from "../../shared/connectors/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml } from "../../shared/html.js";
import { requireElement } from "../core/dom.js";
import { codexIcon } from "../core/codex-icons.js";
import { localizeText, messageHtml, setMessageHtml } from "../i18n/index.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { connectorApi, SystemConnectorApiError } from "./connector-api.js";
import { connectorLabel, openConnectorEditor } from "./connector-editor.js";

function atCheckout(item: ConnectorView) {
  return item.settings.method === "https" && !item.settings.repository;
}
const status: Record<ConnectorView["verification"], MessageId> = {
  unverified: "connectors.verificationUnverified",
  verified: "connectors.verificationVerified",
  failed: "connectors.verificationFailed",
};
function renderConnections(list: HTMLElement, catalog: ConnectorCatalog, msg: (id: MessageId) => string) {
  const action = (item: ConnectorView, kind: string, label: MessageId) =>
    '<button type="button" class="wb-button" data-connector-action="' +
    kind +
    '" data-connector-id="' +
    escapeHtml(item.id) +
    '">' +
    msg(label) +
    "</button>";
  const rows = (items: ConnectorView[]) =>
    items
      .map((item) => {
        const type = catalog.types.find((type) => type.id === item.typeId),
          summaryKey = type?.summaryField && Object.hasOwn(item.settings, type.summaryField) ? type.summaryField : "",
          address =
            (summaryKey ? item.settings[summaryKey] : undefined) ??
            item.settings.repository ??
            item.settings.baseUrl ??
            item.settings.username ??
            item.settings.username ??
            "";
        return (
          '<li class="remote-connection-row connector-connection-row"><span class="remote-node-icon" aria-hidden="true">' +
          codexIcon("link") +
          "</span>" +
          '<div class="remote-node-info"><strong data-i18n-ignore>' +
          escapeHtml(item.name) +
          "</strong><span data-i18n-ignore>" +
          escapeHtml(type ? connectorLabel(type.title) : item.typeId) +
          "</span><span data-i18n-ignore>" +
          escapeHtml(
            item.settings.repositoryScope === "group" ? address.slice(0, address.lastIndexOf("/") + 1) : address,
          ) +
          "</span></div>" +
          '<span class="remote-node-method">' +
          msg(item.enabled ? "connectors.enabled" : "connectors.disabled") +
          " · " +
          msg(atCheckout(item) ? "connectors.verifyCheckout" : status[item.verification]) +
          "</span>" +
          '<div class="remote-node-actions connector-node-actions">' +
          action(item, "edit", "connectors.edit") +
          (atCheckout(item) ? "" : action(item, "test", "connectors.test")) +
          action(item, "enabled", item.enabled ? "connectors.disable" : "connectors.enable") +
          action(item, "delete", "connectors.delete") +
          "</div></li>"
        );
      })
      .join("");
  const bindings = catalog.connections.filter(isLocalKeyBinding);
  const expanded = list.querySelector("details[open]") ? " open" : "";
  const group = bindings.length
    ? `<li><details data-local-bindings${expanded}><summary>${msg("connectors.localBindings")} (${bindings.length})</summary><ul class="remote-connection-list">${rows(bindings)}</ul></details></li>`
    : "";
  setMessageHtml(list, rows(catalog.connections.filter((item) => !isLocalKeyBinding(item))) + group);
}
export function createConnectorWorkspace(t: Translate, category?: "project-git-checkout" | "model-api") {
  let section: HTMLElement | undefined, lifetime: AbortController | undefined, closeEditor: (() => void) | undefined;
  let catalog: ConnectorCatalog = { types: [], connections: [] };
  let busy = false;
  const msg = (id: MessageId) => messageHtml(id, undefined, t);
  function hide() {
    lifetime?.abort();
    lifetime = undefined;
    closeEditor?.();
    closeEditor = undefined;
    section = undefined;
    catalog = { types: [], connections: [] };
    busy = false;
  }
  function feedback(id: MessageId) {
    if (!section) return;
    const target = requireElement("[data-connector-status]", section);
    localizeText(target, id, undefined, t);
    target.hidden = false;
  }
  function render() {
    if (!section) return;
    const list = requireElement("[data-connector-list]", section);
    renderConnections(list, catalog, msg);
    const empty = requireElement("[data-connector-empty]", section);
    empty.hidden = catalog.connections.length > 0;
    (requireElement("[data-connector-add]", section) as HTMLButtonElement).disabled = busy || !catalog.types.length;
    for (const button of list.querySelectorAll<HTMLButtonElement>("button")) button.disabled = busy;
  }
  async function refresh() {
    const active = section,
      signal = lifetime?.signal;
    if (!active || !signal) return;
    try {
      const response = await connectorApi.catalog(signal);
      if (active !== section || signal.aborted) return;
      const types = category ? response.types.filter((type) => type.capabilities?.includes(category)) : response.types;
      catalog = category
        ? { types, connections: response.connections.filter((item) => types.some((type) => type.id === item.typeId)) }
        : response;
      requireElement("[data-connector-refresh]", active).hidden = true;
      render();
    } catch (error) {
      if (active === section && !signal.aborted) {
        requireElement("[data-connector-refresh]", active).hidden = false;
        feedback(error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable");
      }
    }
  }
  function edit(item?: ConnectorView) {
    if (!section || busy || !catalog.types.length) return;
    closeEditor?.();
    closeEditor = openConnectorEditor(
      t,
      catalog.types,
      (saved) => {
        closeEditor = undefined;
        feedback("connectors.saved");
        if (
          category === "project-git-checkout" &&
          !atCheckout(saved) &&
          saved.enabled &&
          saved.verification !== "verified"
        )
          void operate(saved, "test");
        else void refresh();
      },
      item,
    );
  }
  async function operate(item: ConnectorView, action: string) {
    const active = section,
      signal = lifetime?.signal;
    if (!active || !signal || busy) return;
    if (action === "edit") {
      edit(item);
      return;
    }
    if (
      action === "delete" &&
      !(await confirmAction({
        title: "connectors.deleteTitle",
        message: "connectors.deleteConfirm",
        values: { name: item.name },
        confirmText: "connectors.delete",
        signal,
      }))
    )
      return;
    if (active !== section || signal.aborted) return;
    busy = true;
    render();
    try {
      if (action === "delete") {
        await connectorApi.remove(item, signal);
        feedback("connectors.deleted");
      } else if (action === "enabled") {
        await connectorApi.setEnabled(item, signal);
        feedback("connectors.saved");
      } else if (action === "test") {
        const checked = await connectorApi.test(item, signal);
        feedback(checked.verification === "verified" ? "connectors.testPassed" : "connectors.testFailed");
      } else return;
      await refresh();
    } catch (error) {
      if (active === section && !signal.aborted)
        feedback(error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable");
    } finally {
      if (active === section) {
        busy = false;
        render();
      }
    }
  }
  function show(root: HTMLElement) {
    if (section?.parentElement === root) return;
    hide();
    lifetime = new AbortController();
    const active = document.createElement("section");
    section = active;
    active.className = "remote-workspace remote-connections connector-workspace";
    root.replaceChildren(active);
    setMessageHtml(
      active,
      '<header class="remote-heading"><div><h1>' +
        msg(
          category === "project-git-checkout"
            ? "connectors.gitKeys"
            : category
              ? "connectors.modelKeys"
              : "connectors.title",
        ) +
        "</h1><p>" +
        msg(
          category === "project-git-checkout"
            ? "connectors.gitHelp"
            : category
              ? "connectors.sharedHelp"
              : "connectors.description",
        ) +
        "</p></div>" +
        '<button class="wb-button primary" type="button" data-connector-add disabled>' +
        codexIcon("plus") +
        msg(category ? "creation.credentialAdd" : "connectors.add") +
        "</button></header>" +
        '<p role="status" data-connector-status hidden></p><button type="button" class="wb-button" data-connector-refresh hidden>' +
        msg("common.retry") +
        "</button>" +
        '<ul class="remote-connection-list" data-connector-list></ul><p data-connector-empty hidden>' +
        msg("connectors.empty") +
        "</p>",
    );
    requireElement("[data-connector-add]", active).addEventListener("click", () => edit());
    requireElement("[data-connector-refresh]", active).addEventListener("click", () => void refresh());
    active.addEventListener("click", (event) => {
      const button =
        event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-connector-action]") : null;
      const item = catalog.connections.find((item) => item.id === button?.dataset.connectorId);
      if (item && button?.dataset.connectorAction) void operate(item, button.dataset.connectorAction);
    });
    feedback("connectors.loading");
    void refresh().then(() => {
      if (active === section && catalog.types.length) requireElement("[data-connector-status]", active).hidden = true;
    });
  }
  return { show, hide };
}
