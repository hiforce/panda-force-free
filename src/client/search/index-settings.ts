import type { Translate } from "../../shared/i18n/messages.js";
import type { SearchSettings } from "../../shared/search/contracts.js";
import { escapeHtml as e } from "../../shared/html.js";
import { isRecord } from "../../shared/records.js";
import { searchSettings } from "../../shared/search/validation.js";
import { AsyncViewState } from "../core/async-view-state.js";
import { setMessageHtml } from "../i18n/index.js";
import { bindSearchApi, searchRequest, SearchRequestError, type SearchStatus, type SearchResults } from "./api.js";
import { searchAuditHtml } from "./audit-view.js";
import { searchProgressHtml } from "./progress-view.js";
import { searchResultsHtml, searchStateLabel } from "./results.js";
import {
  bindSearchSubmit,
  searchValue as value,
  searchChecked as checked,
  type RunSearchAction,
} from "./form-fields.js";
import { bindSearchIndexSelection, type SearchScopePreview } from "./index-selection.js";
import { bindSearchPolicyHistory } from "./policy-history.js";
import { fillSearchContentKinds, readSearchContentKinds } from "./content-kinds.js";

function renderIndexStatus(host: HTMLElement, next: SearchStatus, t: Translate) {
  const locale = document.documentElement.lang || "en";
  host.querySelector<HTMLFieldSetElement>("[data-index-form] fieldset")!.disabled = false;
  host.querySelector("[data-scope-status]")!.textContent =
    searchStateLabel(next.state, t) +
    (next.settings.fulltext ? " · " + t("search.documentCount", { count: next.documentCount }) : "");
  const usage = host.querySelector<HTMLElement>("[data-embedding-usage]")!;
  usage.hidden = !next.embedding;
  usage.textContent = next.embedding
    ? t("search.embeddingUsage", {
        ...next.embedding,
        reset: new Date(next.embedding.resetsAt).toLocaleString(locale),
      }) +
      " " +
      t("search.embeddingUsageHint")
    : "";
  setMessageHtml(host.querySelector<HTMLElement>("[data-index-audit-report]")!, searchAuditHtml(next, t, locale));
  setMessageHtml(host.querySelector<HTMLElement>("[data-index-progress]")!, searchProgressHtml(next, t, locale));
  const pending = next.state === "queued" || next.state === "running";
  host.querySelector<HTMLButtonElement>("[data-index-rebuild]")!.disabled = !next.settings.enabled || pending;
  host.querySelector<HTMLButtonElement>("[data-index-audit]")!.disabled =
    !next.settings.enabled || !!next.audit?.running || pending;
  return pending || next.audit?.running || next.audit?.queued;
}

function readIndexSettings(
  form: HTMLFormElement,
  base: SearchSettings,
  knowledge: SearchSettings["knowledge"],
): SearchSettings {
  const paths = (name: string) =>
    value(form, name)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  return {
    ...base,
    ...readSearchContentKinds(form, base),
    enabled: checked(form, "enabled"),
    fulltext: checked(form, "fulltext"),
    vector: checked(form, "vector"),
    knowledge,
    analyzer: value(form, "analyzer"),
    include: paths("include"),
    exclude: paths("exclude"),
  };
}

function scopePreviewHtml(result: SearchScopePreview, t: Translate) {
  const rows = result.documents.map(
    (d) =>
      `<li><strong data-i18n-ignore>${e(d.title)}</strong><span data-i18n-ignore>${e(d.path)}</span><small>${e(t(d.selected ? "search.included" : "search.excluded"))}</small></li>`,
  );
  const limited = result.truncated ? " · " + e(t("search.previewLimited")) : "";
  return `<p>${e(t("search.documentCount", { count: result.total }))}${limited}</p><ul class="search-scope-preview">${rows.join("")}</ul>`;
}

export function bindSearchIndexSettings(
  host: HTMLElement,
  t: Translate,
  signal: AbortSignal,
  {
    run,
    notice,
    clearStaleNotice,
  }: {
    run: RunSearchAction;
    notice(message: string, isCurrent?: () => boolean): void;
    clearStaleNotice(): void;
  },
) {
  const api = bindSearchApi(signal);
  const statusRead = new AsyncViewState(signal);
  const get = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const project = get<HTMLSelectElement>("[data-scope-project]");
  const source = get<HTMLSelectElement>("[data-scope-source]");
  const form = get<HTMLFormElement>("[data-index-form]");
  const testMode = get<HTMLSelectElement>("[data-search-mode]");
  const testResults = get("[data-test-results]");
  const previewResults = get("[data-index-preview-results]");
  const scope = () => ({ project: project.value, source: source.value });
  let scopeEpoch = 0;
  let queryEpoch = 0;
  let editEpoch = 0;
  let dirty = false;
  let draft: { revision: number; settings: SearchSettings } | null = null;
  const markDirty = () => {
    dirty = true;
    editEpoch++;
  };
  const selection = bindSearchIndexSelection(host, t, markDirty);

  function fill(settings: SearchSettings) {
    selection.fill(settings);
    fillSearchContentKinds(form, settings);
    (form.elements.namedItem("pf-search-enabled") as HTMLInputElement).checked = settings.enabled;
    (form.elements.namedItem("pf-search-analyzer") as HTMLSelectElement).value = settings.analyzer;
    (form.elements.namedItem("pf-search-include") as HTMLTextAreaElement).value = settings.include.join("\n");
    (form.elements.namedItem("pf-search-exclude") as HTMLTextAreaElement).value = settings.exclude.join("\n");
  }

  const policyHistory = bindSearchPolicyHistory(host, t, {
    signal,
    scope,
    choose(settings) {
      if (!draft) return;
      draft.settings = structuredClone(settings);
      fill(settings);
      markDirty();
      const selected = scopeEpoch;
      notice(t("search.policyDraftLoaded"), () => currentScope(selected));
    },
  });

  function reset() {
    draft = null;
    dirty = false;
    selection.reset();
    policyHistory.reset();
    get<HTMLFieldSetElement>("[data-index-form] fieldset").disabled = true;
    get("[data-scope-status]").textContent = t("search.loading");
    get("[data-index-audit-report]").replaceChildren();
    get("[data-index-progress]").replaceChildren();
    get<HTMLButtonElement>("[data-index-audit]").disabled = true;
    testResults.replaceChildren();
    previewResults.replaceChildren();
  }

  async function readScope(attempt = 0) {
    if (signal.aborted) return;
    const request = statusRead.start();
    if (attempt === 0) reset();
    const requested = scope();
    try {
      const next = await searchRequest<SearchStatus>(
        "/status?" + new URLSearchParams(requested),
        "GET",
        undefined,
        request.signal,
      );
      if (!request.isCurrent()) return;
      if (!isRecord(next) || next.source !== requested.source || !Number.isSafeInteger(next.revision))
        throw new SearchRequestError("unavailable");
      const settings = searchSettings(next.settings);
      if (!dirty) {
        fill(settings);
        draft = { revision: next.revision, settings };
      }
      policyHistory.update(next.projectPolicy);
      if (renderIndexStatus(host, next, t))
        statusRead.schedule(() => void readScope(attempt + 1), attempt < 30 ? 1000 : 5000);
    } catch {
      if (request.isCurrent()) get("[data-scope-status]").textContent = t("search.unavailable");
    }
  }

  const currentScope = (selected: number) => !signal.aborted && selected === scopeEpoch;
  const currentQuery = (tested: number) => !signal.aborted && tested === queryEpoch;
  const runForScope: RunSearchAction = (work) => {
    const selected = scopeEpoch;
    return run(work, () => currentScope(selected));
  };
  const runForQuery: RunSearchAction = (work) => {
    const tested = queryEpoch;
    return run(work, () => currentQuery(tested));
  };
  const changeScope = () => {
    scopeEpoch++;
    queryEpoch++;
    clearStaleNotice();
    const url = new URL(location.href);
    url.searchParams.set("indexProject", project.value);
    url.searchParams.set("indexSource", source.value);
    history.replaceState(history.state, "", url);
    void readScope();
  };
  project.onchange = source.onchange = changeScope;
  form.oninput = markDirty;
  bindSearchSubmit(form, runForScope, async (submitted) => {
    if (!draft) throw new SearchRequestError("conflict");
    const submittedScope = scopeEpoch;
    const submittedEdit = editEpoch;
    const submittedRevision = draft.revision;
    const result = await api<unknown>("/settings", "PUT", {
      ...scope(),
      revision: submittedRevision,
      settings: readIndexSettings(submitted, draft.settings, selection.read()),
    });
    if (!currentScope(submittedScope) || !draft) return;
    if (!isRecord(result) || !Number.isSafeInteger(result.revision) || result.revision !== submittedRevision + 1)
      throw new SearchRequestError("unavailable");
    if (submittedEdit !== editEpoch) {
      draft.revision = result.revision;
      await readScope(1);
    } else {
      await readScope();
    }
  });
  get<HTMLButtonElement>("[data-index-rebuild]").onclick = () =>
    void runForScope(async () => {
      const submittedScope = scopeEpoch;
      await api("/rebuild", "POST", scope());
      if (currentScope(submittedScope)) await readScope(1);
    });
  get<HTMLButtonElement>("[data-index-audit]").onclick = () =>
    void runForScope(async () => {
      const selected = scopeEpoch;
      await api("/audit", "POST", scope());
      if (currentScope(selected)) await readScope(1);
    });
  const preview = (present: (result: SearchScopePreview) => void) =>
    void runForScope(async () => {
      const selected = scopeEpoch;
      const result = await api<SearchScopePreview>("/preview", "POST", scope());
      if (currentScope(selected)) present(result);
    });
  get<HTMLButtonElement>("[data-index-pick]").onclick = () => preview(selection.show);
  get<HTMLButtonElement>("[data-index-preview]").onclick = () =>
    preview((result) => setMessageHtml(previewResults, scopePreviewHtml(result, t)));
  testMode.onchange = () => {
    queryEpoch++;
    clearStaleNotice();
    testResults.replaceChildren();
    get("[data-search-mode-hint]").hidden = testMode.value === "text";
  };
  bindSearchSubmit(get<HTMLFormElement>("[data-test-form]"), runForQuery, async (submitted) => {
    const tested = queryEpoch;
    const result = await api<SearchResults>("/test", "POST", {
      ...scope(),
      query: value(submitted, "query"),
      mode: value(submitted, "mode"),
    });
    if (!currentQuery(tested)) return;
    setMessageHtml(testResults, searchResultsHtml(result, t));
    notice(result.failure ? t("search.indexFailed") : searchStateLabel(result.state, t), () => currentQuery(tested));
    await readScope(1);
  });

  void readScope();
  return {
    close() {
      statusRead.cancel();
      policyHistory.close();
    },
  };
}
