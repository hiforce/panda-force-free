import { createManagedTemplateDetail } from "./detail.js";
import { loadTemplateDetails } from "./lazy-details.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { ManagedTemplate } from "../../shared/templates/catalog.js";
import type { TemplateCommands } from "./command-port.js";
import { errorText, getBrowserI18n } from "../i18n/index.js";
import { PluginApiError } from "../plugins/api.js";
import type { SkillWorkspaceActions } from "../skill-workspace/ports.js";
import { createTemplateCatalogSession } from "./catalog-session.js";
import {
  bindTemplateCatalogControls,
  defaultCatalogFilters,
  type TemplateManagerScope,
  type TemplateCatalogView,
} from "./catalog-view.js";
import { loadTemplateCommands } from "./lazy-commands.js";
import { loadWritingSkillAuthoring, prepareWritingSkillEditor } from "./lazy-authoring.js";
import type { WritingSkillAuthoring } from "./authoring-port.js";
import { managedTemplatesApi as api } from "./api.js";

export type { TemplateManagerScope } from "./catalog-view.js";

/** Owns the lazy command and detail lifecycle alongside a mounted catalog. */
export function createTemplateManager(
  t: Translate,
  identity: string | undefined,
  applySkill?: (selection: import("../../shared/creation/contracts.js").CreationSkillSelection) => void,
) {
  let workspace: SkillWorkspaceActions | null = null;
  let itemRead: AbortController | null = null;
  let commands: TemplateCommands | null = null;
  let authoring: WritingSkillAuthoring | null = null;
  let detail: ReturnType<typeof createManagedTemplateDetail> | null = null;
  let preparingEditor = false;
  let preparingAuthoring = false;
  let unbind: (() => void) | undefined;
  const catalog = createTemplateCatalogSession(t, () => workspace, syncWorkspace);

  function syncWorkspace() {
    if (!catalog.view || !workspace) return;
    catalog.view.syncPins(workspace);
    detail?.syncWorkspace();
  }
  function notice(text: string, failed = false) {
    catalog.view?.notice(text, failed);
  }
  function creationStatus(busy: boolean) {
    catalog.view?.creationStatus(busy || preparingAuthoring);
  }
  function reload() {
    void catalog.reload();
  }
  function prepareEditor(event: Event) {
    if (preparingEditor || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('[data-template-action="article"]');
    if (!button || button.disabled || button.hidden) return;
    preparingEditor = true;
    void prepareWritingSkillEditor().catch(() => {
      preparingEditor = false;
    });
  }
  async function getCommands() {
    const captured = catalog.capture();
    notice(t("plugins.working"));
    const runtime = await loadTemplateCommands();
    if (!captured.current() || !captured.view?.root.isConnected) return null;
    commands ??= runtime.createTemplateCommands(t, identity, {
      refresh: reload,
      notice,
      creationStatus,
      applySkill,
    });
    notice("");
    return commands;
  }
  async function getAuthoring() {
    const captured = catalog.capture();
    notice(t("plugins.working"));
    const runtime = await loadWritingSkillAuthoring();
    if (!captured.current() || !captured.view?.root.isConnected) return null;
    authoring ??= runtime.createTemplateAuthoring(
      t,
      identity || "local",
      reload,
      (error) =>
        notice(
          errorText(error instanceof PluginApiError ? error.payload : null, t, "plugins.packageUnavailable"),
          true,
        ),
      creationStatus,
    );
    notice("");
    return authoring;
  }
  async function command(action: string, item?: ManagedTemplate) {
    if (action === "detail" && item) {
      detail ??= createManagedTemplateDetail(
        t,
        async () =>
          (await loadTemplateDetails()).templateDetailAdapters(
            t,
            identity,
            getCommands,
            getAuthoring,
            loadTemplateCommands,
            applySkill,
          ),
        reload,
        () => workspace,
      );
      await detail.open(item);
      return;
    }
    const captured = catalog.capture();
    const writing = action === "article" || action === "article-drafts";
    if (writing && preparingAuthoring) return;
    if (writing) {
      preparingAuthoring = true;
      creationStatus(true);
    }
    try {
      if (writing) {
        const current = await getAuthoring();
        if (action === "article") await current?.create();
        else current?.library();
      } else {
        const current = await getCommands();
        await current?.run(action);
      }
    } catch (error) {
      if (captured.current())
        notice(
          errorText(error instanceof PluginApiError ? error.payload : null, t, "plugins.packageUnavailable"),
          true,
        );
    } finally {
      if (writing) {
        preparingAuthoring = false;
        creationStatus(authoring?.creating || false);
      }
    }
  }

  async function openItem(key: string) {
    const captured = catalog.capture();
    if (!captured.view) return;
    itemRead?.abort();
    const current = new AbortController();
    itemRead = current;
    const timer = setTimeout(() => current.abort(), 12000);
    notice(t("skillWorkspace.opening"));
    try {
      const item = await api.item(key, current.signal);
      if (itemRead !== current || !captured.current()) return;
      await command("detail", item);
      if (captured.view === catalog.view) notice("");
    } catch (error) {
      if (itemRead === current && captured.current())
        notice(
          errorText(error instanceof PluginApiError ? error.payload : null, t, "skillWorkspace.skillUnavailable"),
          true,
        );
    } finally {
      clearTimeout(timer);
      if (itemRead === current) itemRead = null;
    }
  }

  function runCatalogAction(view: TemplateCatalogView, button: HTMLButtonElement, action: string) {
    switch (action) {
      case "filters":
        view.toggleFilters(button);
        return;
      case "clear-filters":
        view.filters(defaultCatalogFilters);
        void catalog.refresh();
        return;
      case "refresh":
      case "more":
        void catalog.refresh(action === "more");
        return;
      case "pin": {
        const item = catalog.find(button.dataset.skillsPinKey);
        if (item) void workspace?.togglePin(item).catch(() => notice(t("skillWorkspace.skillUnavailable"), true));
        return;
      }
      case "detail": {
        const item = catalog.find(button.dataset.templateKey);
        if (item) void command(action, item);
        return;
      }
      case "import":
      case "source-import":
      case "drafts":
      case "article":
      case "article-drafts":
        void command(action);
    }
  }

  function show(root: HTMLElement, scope: TemplateManagerScope = {}) {
    catalog.mount(root, scope);
    const view = catalog.view!;
    unbind?.();
    unbind = bindTemplateCatalogControls(root, {
      action: (button, action) => runCatalogAction(view, button, action),
      prepareEditor,
      search: catalog.scheduleRefresh,
      filter: () => void catalog.refresh(),
    });
    creationStatus(authoring?.creating || false);
    void catalog.refresh(false, true);
  }

  function hide() {
    catalog.unmount();
    itemRead?.abort();
    unbind?.();
    unbind = undefined;
    detail?.close();
    commands?.close();
    authoring?.close();
  }

  getBrowserI18n().subscribe(catalog.localize);
  return {
    setWorkspaceActions(value: SkillWorkspaceActions | null) {
      workspace = value;
    },
    syncWorkspace,
    reload: catalog.reload,
    openItem,
    show,
    hide,
  };
}
