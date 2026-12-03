import type { ManagedTemplate, TemplateCatalogPage } from "../../shared/templates/catalog.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { errorText } from "../i18n/index.js";
import { PluginApiError } from "../plugins/api.js";
import type { SkillWorkspaceActions } from "../skill-workspace/ports.js";
import { loadTemplatePreviewCovers } from "../template-previews/cards.js";
import { managedTemplatesApi as api } from "./api.js";
import { TemplateCatalogCache } from "./catalog-cache.js";
import { type CatalogFilters, type TemplateManagerScope, TemplateCatalogView } from "./catalog-view.js";

function scopeKey(scope: TemplateManagerScope, workspace: SkillWorkspaceActions | null) {
  const { section, domain, collection, engine, format } = scope;
  return JSON.stringify([
    section ?? "",
    domain ?? "",
    collection ?? "",
    engine ?? "",
    format ?? "",
    Boolean(workspace),
  ]);
}

function catalogQuery(
  scope: TemplateManagerScope,
  filters: CatalogFilters,
  workspace: SkillWorkspaceActions | null,
  cursor: string | null,
) {
  const { type, state, search } = filters;
  const query = new URLSearchParams({ limit: "24", view: "gallery", type, state, search });
  if (workspace) query.set("order", "purpose");
  for (const key of ["section", "domain", "engine", "format", "collection"] as const) {
    const value = scope[key];
    if (value && !(key === "section" && scope.collection)) query.set(key, value);
  }
  if (cursor) query.set("cursor", cursor);
  return query;
}

/** One mounted catalog owns its pagination, cached filters and in-flight list read. */
export function createTemplateCatalogSession(
  t: Translate,
  currentWorkspace: () => SkillWorkspaceActions | null,
  syncWorkspace: () => void,
) {
  const cache = new TemplateCatalogCache();
  const filtersByScope = new Map<string, CatalogFilters>();
  let view: TemplateCatalogView | null = null;
  let generation = 0;
  let read: AbortController | null = null;
  let debounce: ReturnType<typeof setTimeout> | null = null;
  let busy = false;
  let entries: ManagedTemplate[] = [];
  let total = 0;
  let cursor: string | null = null;

  function cancelRead() {
    generation++;
    read?.abort();
    read = null;
    if (debounce) clearTimeout(debounce);
    debounce = null;
  }

  function capture() {
    const target = view;
    const timestamp = generation;
    return {
      view: target,
      current: () => view === target && generation === timestamp,
    };
  }

  async function refresh(more = false, cached = false) {
    const target = view;
    if (!target || (more && (busy || !cursor))) return;
    cancelRead();
    const request = new AbortController();
    read = request;
    const { current } = capture();
    const skills = target.scope.domain === "skills";
    busy = true;
    target.controls(busy, cursor);
    if (skills) {
      target.notice("");
      target.progress("creation.loadingSkill");
    } else target.notice(t("plugins.working"));
    const query = catalogQuery(target.scope, target.filters(), currentWorkspace(), more ? cursor : null);
    const filtered = [query.get("search"), query.get("type"), query.get("state")].some(
      (value) => value && value !== "all",
    );
    const draw = (page: TemplateCatalogPage) => {
      entries = more ? [...entries, ...page.templates] : page.templates;
      total = page.total;
      cursor = page.nextCursor;
      target.draw(entries, filtered, currentWorkspace());
      void loadTemplatePreviewCovers(target.grid, entries, current);
      target.count(entries.length, total);
      syncWorkspace();
    };
    const cacheKey = query.toString();
    const saved = cached && !more ? cache.read(cacheKey) : null;
    if (saved) {
      draw(saved);
      if (skills) target.progress("templates.updating");
      else target.notice(t("templates.updating"));
    }
    try {
      const page = await api.list(query, request.signal);
      if (!current()) return;
      if (!more) cache.write(cacheKey, page);
      draw(page);
      target.notice("");
    } catch (error) {
      if (!current()) return;
      if (error instanceof PluginApiError && [401, 403].includes(error.status)) {
        cache.clear();
        entries = [];
        cursor = null;
        target.clear();
      }
      target.failure(
        errorText(error instanceof PluginApiError ? error.payload : null, t, "plugins.packageUnavailable"),
      );
    } finally {
      if (current()) {
        read = null;
        busy = false;
        target.progress();
        target.controls(busy, cursor);
      }
    }
  }

  return {
    get view() {
      return view;
    },
    capture,
    mount(root: HTMLElement, scope: TemplateManagerScope) {
      view = new TemplateCatalogView(t, root, scope);
      const remembered = filtersByScope.get(scopeKey(scope, currentWorkspace()));
      if (remembered) view.filters(remembered);
    },
    unmount() {
      if (view) {
        filtersByScope.set(scopeKey(view.scope, currentWorkspace()), view.filters());
        if (filtersByScope.size > 24) filtersByScope.delete(filtersByScope.keys().next().value!);
      }
      cancelRead();
      view = null;
      entries = [];
      cursor = null;
      busy = false;
    },
    find(key: string | undefined) {
      return entries.find((entry) => entry.key === key);
    },
    localize() {
      if (!view) return;
      view.localize(entries);
      view.count(entries.length, total);
      syncWorkspace();
    },
    scheduleRefresh() {
      cancelRead();
      debounce = setTimeout(() => void refresh(), 220);
    },
    reload() {
      cache.clear();
      return refresh();
    },
    refresh,
  };
}
