import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml } from "../i18n/index.js";
import { bindSearchApi, searchProjects, SearchRequestError, type SearchCatalog } from "./api.js";
import { searchSettingsHtml } from "./settings-view.js";
import { bindSearchConfiguration, type SearchConfigurationActions } from "./configuration.js";
import { bindSearchIndexSettings } from "./index-settings.js";
import { bindSearchAnalyzerSettings } from "./analyzer-settings.js";
import { bindVectorStorage } from "./vector-storage.js";

const errorKeys = {
  invalidInput: "search.invalidInput",
  unavailable: "search.unavailable",
  conflict: "search.conflict",
  notFound: "search.notFound",
  limit: "search.limit",
  configuration: "search.configuration",
  indexChanged: "search.indexChanged",
  forbidden: "search.forbidden",
  notReady: "search.notReady",
} as const;

const scopeFields = [
  ["project", "indexProject"],
  ["source", "indexSource"],
] as const;

function renderSearchSettings(
  host: HTMLElement,
  catalog: SearchCatalog,
  projects: Awaited<ReturnType<typeof searchProjects>>,
  t: Translate,
  actions: Omit<SearchConfigurationActions, "api"> & { clearStaleNotice(): void },
) {
  const locationScope = new URL(location.href).searchParams;
  const previous = scopeFields.map(
    ([key, parameter]) =>
      host.querySelector<HTMLSelectElement>("[data-scope-" + key + "]")?.value ?? locationScope.get(parameter),
  );
  const connectionsOpen = host.querySelector<HTMLDetailsElement>(".search-connections")?.open ?? false;
  setMessageHtml(host, searchSettingsHtml(catalog, projects, t));
  if (!catalog.administrator) return;
  for (const [index, [key]] of scopeFields.entries()) {
    const field = host.querySelector<HTMLSelectElement>("[data-scope-" + key + "]")!;
    const selected = previous[index];
    if (selected && [...field.options].some((option) => option.value === selected)) field.value = selected;
  }
  host.querySelector<HTMLDetailsElement>(".search-connections")!.open = connectionsOpen;

  const view = new AbortController();
  const api = bindSearchApi(view.signal);
  bindSearchConfiguration(host, catalog, t, { ...actions, api });
  const vectors = bindVectorStorage(host, t, view.signal);
  const index = bindSearchIndexSettings(host, t, view.signal, actions);
  bindSearchAnalyzerSettings(host, t, view.signal, actions);
  return () => {
    view.abort();
    vectors.close();
    index.close();
  };
}

function mountSearchSettings(host: HTMLElement, t: Translate) {
  const mount = new AbortController();
  const api = bindSearchApi(mount.signal);
  const noticeElement = () => host.querySelector<HTMLElement>("[data-search-notice]")!;
  let busy = false;
  let closeView: (() => void) | undefined;
  let noticeOwner: (() => boolean) | undefined;
  const notice = (message: string, isCurrent?: () => boolean) => {
    if (mount.signal.aborted || isCurrent?.() === false) return;
    noticeOwner = isCurrent;
    noticeElement().textContent = message;
  };
  const clearStaleNotice = () => {
    if (noticeOwner?.() === false) notice("");
  };

  async function run(work: () => Promise<void>, isCurrent?: () => boolean) {
    if (mount.signal.aborted || busy) return;
    busy = true;
    notice(t("search.working"), isCurrent);
    host.setAttribute("aria-busy", "true");
    try {
      await work();
      if (mount.signal.aborted || isCurrent?.() === false) return;
      const current = noticeElement().textContent;
      if (!current || current === t("search.working")) notice(t("search.saved"), isCurrent);
    } catch (error) {
      notice(
        t(
          error instanceof SearchRequestError
            ? (errorKeys[error.code as keyof typeof errorKeys] ?? "search.unavailable")
            : "search.unavailable",
        ),
      );
    } finally {
      if (!mount.signal.aborted) {
        busy = false;
        host.removeAttribute("aria-busy");
      }
    }
  }

  host.classList.add("search-settings", "wb-form");
  setMessageHtml(
    host,
    `<header class="resource-heading"><h1>${e(t("search.settingsTitle"))}</h1></header><p data-search-notice role="status">${e(t("search.loading"))}</p>`,
  );
  const projects = searchProjects(mount.signal);
  const reload = async () => {
    const [catalog, list] = await Promise.all([api<SearchCatalog>("/catalog"), projects]);
    if (mount.signal.aborted) return;
    closeView?.();
    closeView = renderSearchSettings(host, catalog, list, t, { run, reload, notice, clearStaleNotice });
  };
  void reload().catch(() => notice(t("search.unavailable")));

  return () => {
    mount.abort();
    closeView?.();
    const secret = host.querySelector<HTMLInputElement>('[data-connection-form] [name="pf-search-secret"]');
    if (secret) secret.value = "";
    host.removeAttribute("aria-busy");
  };
}

export function createSearchSettings(t: Translate) {
  let close: (() => void) | undefined;
  return {
    show(target: HTMLElement) {
      close?.();
      close = mountSearchSettings(target, t);
    },
    hide() {
      close?.();
      close = undefined;
    },
  };
}
