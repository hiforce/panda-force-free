import type { BotConnectionView, BotIntegrationView } from "../../shared/bots/integrations.js";
import { setMessageHtml } from "../i18n/index.js";
import type { BotContext } from "./ui.js";
import { botIntegrationsPage } from "./integration-view.js";
import { confirmBotRun, openBotReply, showBotPreview } from "./integration-dialogs.js";
import { createIntegrationResults, integrationTabs, type IntegrationTab } from "./integration-results.js";
import { openBotIntegrationEditor } from "./integration-editor.js";
import { openBotConnectionEditor } from "./connection-editor.js";
interface RunPayload {
  requestId: string;
  revision: number;
  preview: boolean;
}

const definiteRunFailures = new Set(["staleIntegration", "invalidRun", "integrationBusy", "notFound", "forbidden"]);

function integrationRunCommand(api: BotContext["api"], base: string) {
  const pendingRuns = new Map<string, RunPayload>();
  const inFlight = new Map<string, Promise<void>>();

  async function submit(key: string, integrationId: string, preview: boolean) {
    let payload = pendingRuns.get(key);
    if (!payload) {
      const snapshot = await api<{ integrations: BotIntegrationView[] }>(base);
      const entry = snapshot.integrations.find((value) => value.config.id === integrationId);
      if (!entry) throw new Error("notFound");
      payload = { requestId: crypto.randomUUID(), revision: entry.revision, preview };
      pendingRuns.set(key, payload);
    }
    try {
      await api(`${base}/${encodeURIComponent(integrationId)}/runs`, "POST", payload);
    } catch (error) {
      if (error instanceof Error && definiteRunFailures.has(error.message)) pendingRuns.delete(key);
      throw error;
    }
    pendingRuns.delete(key);
  }

  return (integrationId: string, preview: boolean) => {
    const key = `${integrationId}:${preview}`;
    const existing = inFlight.get(key);
    if (existing) return existing;
    const request = submit(key, integrationId, preview).finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, request);
    return request;
  };
}

export function createBotIntegrations(context: BotContext, host: HTMLElement, botId: string) {
  const dialogHost = host.closest<HTMLElement>(".bot-workspace") ?? host;
  let alive = true,
    fingerprint = "",
    connections: BotConnectionView[] = [],
    integrations: BotIntegrationView[] = [],
    selected = "",
    connectionsOpen = false;
  let requestedCatalog: AbortController | undefined;
  const base = "/" + botId + "/integrations";
  const results = createIntegrationResults(context.api, render);
  const submitRun = integrationRunCommand(context.api, base);
  const selectedBase = () => (selected ? `${base}/${encodeURIComponent(selected)}` : "");
  const id = (value: string) => encodeURIComponent(value);
  function editor(current?: BotIntegrationView) {
    openBotIntegrationEditor(dialogHost, context, botId, connections, current);
  }
  function render() {
    const focused = document.activeElement;
    const active =
      focused instanceof HTMLElement && host.contains(focused) ? focused.dataset.integrationFocus : undefined;
    const page = { botId, connectionsOpen, connections, integrations, selected, ...results.view() };
    const nextFingerprint = JSON.stringify(page);
    if (!alive || nextFingerprint === fingerprint) return;
    fingerprint = nextFingerprint;
    setMessageHtml(host, botIntegrationsPage(page, context.t));
    if (active)
      host
        .querySelector<HTMLElement>(`[data-integration-focus="${CSS.escape(active)}"]`)
        ?.focus({ preventScroll: true });
    host.querySelector<HTMLButtonElement>("[data-add-integration]")!.onclick = () => editor();
    host.querySelector<HTMLButtonElement>("[data-connections]")!.onclick = () => {
      connectionsOpen = !connectionsOpen;
      render();
    };
    host
      .querySelector<HTMLButtonElement>("[data-add-connection]")
      ?.addEventListener("click", () => openBotConnectionEditor(dialogHost, context));
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-select-integration]"))
      b.onclick = () => void context.execute(() => select(b.dataset.selectIntegration!, results.view().tab));
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-tab]"))
      b.onclick = () => {
        const tab = integrationTabs.find(([key]) => key === b.dataset.tab)?.[0];
        if (tab) void context.execute(() => select(selected, tab));
      };
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-edit-integration]"))
      b.onclick = () => editor(integrations.find((v) => v.config.id === b.dataset.editIntegration));
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-edit-connection]"))
      b.onclick = () =>
        openBotConnectionEditor(
          dialogHost,
          context,
          connections.find((v) => v.id === b.dataset.editConnection),
        );
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-toggle-connection]"))
      b.onclick = () => {
        const c = connections.find((v) => v.id === b.dataset.toggleConnection)!;
        action(b, () =>
          context.api("/connections", "POST", {
            id: c.id,
            revision: c.revision,
            name: c.name,
            kind: c.kind,
            enabled: c.state === "disabled",
          }),
        );
      };
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-test]"))
      b.onclick = () =>
        action(b, async () => {
          await context.api("/connections/" + b.dataset.test + "/test", "POST", {});
          context.notice(context.t("bots.connectionTested"));
        });
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-run]"))
      b.onclick = () => {
        const integrationId = b.dataset.run!,
          preview = b.dataset.preview === "true";
        if (preview) action(b, () => run(integrationId, true), false);
        else {
          confirmBotRun(dialogHost, context, () => run(integrationId, false));
        }
      };
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-cancel-run]"))
      b.onclick = () =>
        action(b, () => context.api(selectedBase() + "/runs/" + id(b.dataset.cancelRun!) + "/cancel", "POST", {}));
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-preview-run]"))
      b.onclick = () =>
        action(
          b,
          () =>
            showBotPreview(
              dialogHost,
              context,
              selectedBase() + "/runs/" + id(b.dataset.previewRun!),
              results.signal(),
            ),
          false,
        );
    for (const b of host.querySelectorAll<HTMLButtonElement>("[data-send-reply]"))
      b.onclick = () => {
        const message = results.view().channelItems.find((item) => item.id === b.dataset.sendReply);
        if (message) openBotReply(dialogHost, context, message, selectedBase(), reload);
      };
    for (const key of ["retry", "reconcile"] as const)
      for (const b of host.querySelectorAll<HTMLButtonElement>("[data-" + key + "]"))
        b.onclick = () =>
          action(b, () => context.api(selectedBase() + "/deliveries/" + id(b.dataset[key]!) + "/" + key, "POST", {}));
    host.querySelector<HTMLButtonElement>("[data-more]")?.addEventListener("click", () => {
      const before = results.view().next;
      if (before) void context.execute(() => results.load(before));
    });
  }
  function showSelection(integrationId: string, tab: IntegrationTab) {
    selected = integrationId;
    results.select(selectedBase(), tab);
    render();
  }
  function select(integrationId: string, tab: IntegrationTab) {
    showSelection(integrationId, tab);
    return results.load();
  }
  function action(b: HTMLButtonElement, work: () => Promise<unknown>, refresh = true) {
    if (b.disabled) return;
    b.disabled = true;
    void context.execute(async () => {
      try {
        await work();
        if (refresh) await reload();
      } finally {
        b.disabled = false;
      }
    });
  }
  async function run(integrationId: string, preview: boolean) {
    const selection = results.signal();
    await submitRun(integrationId, preview);
    if (!alive) return;
    if (!selection.aborted) {
      showSelection(integrationId, "runs");
      void context.execute(() => results.load());
    }
    void context.execute(reload);
  }
  async function reload() {
    if (!alive) return;
    requestedCatalog?.abort();
    const request = new AbortController();
    requestedCatalog = request;
    try {
      const value = await context.api<{ integrations: BotIntegrationView[]; connections: BotConnectionView[] }>(
        base,
        "GET",
        undefined,
        request.signal,
      );
      if (requestedCatalog !== request || !alive) return;
      integrations = value.integrations;
      connections = value.connections;
      const next = integrations.some((item) => item.config.id === selected)
        ? selected
        : (integrations[0]?.config.id ?? "");
      await select(next, results.view().tab);
    } catch (error) {
      if (!request.signal.aborted) throw error;
    } finally {
      if (requestedCatalog === request) requestedCatalog = undefined;
    }
  }
  return {
    reload,
    hide() {
      alive = false;
      requestedCatalog?.abort();
      results.select("", results.view().tab);
    },
  };
}
