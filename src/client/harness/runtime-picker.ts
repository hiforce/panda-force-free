import type { HarnessCreationWorkspace } from "../contracts/harness.js";
import type { StateReader } from "../contracts/ownership.js";
import { parseWorkbenchRoute } from "../navigation/workbench-route.js";
import type { HarnessRuntimeCatalogs } from "./runtime-catalogs.js";
import { createHarnessRuntimeSwitch } from "./runtime-switch.js";
import { escapeHtml } from "../../shared/html.js";
import { harnessId } from "../../shared/engine/session-reference.js";
import type { HarnessCatalog, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { NoticesPort } from "../contracts/shell-ports.js";
import { codexIcon } from "../core/codex-icons.js";
import { setMessageHtml } from "../i18n/index.js";
import { bindMenuDismiss, mountSessionMenu, restoreSessionMenu } from "../ui/composer-menu.js";
import type { HarnessCatalogScope } from "./runtime-catalogs.js";

type MenuPhase = "loading" | "error" | "ready";
interface PickerView {
  identity: string;
  scope: HarnessCatalogScope;
  catalog: HarnessCatalog | null;
  runtimeId?: string | null;
  pending?: boolean;
  switchingId: string;
  busy: boolean;
  blocked: boolean;
  visible: boolean;
}

const switchNotice = "harness-runtime-switch";

/** Owns the composer menu and the notice for the currently visible switch attempt. */
export function createHarnessRuntimePicker(options: {
  trigger: HTMLButtonElement;
  t: Translate;
  notices: Pick<NoticesPort, "addPersistentError" | "removePersistentError">;
  read(): PickerView;
  choose(id: string): Promise<string>;
  warm(id: string): void;
  loadCreation(): Promise<void>;
}) {
  const { t, trigger, notices } = options;
  const model = document.querySelector<HTMLButtonElement>("#modelButton");
  const lifetime = new AbortController();
  const panel = document.createElement("div");
  panel.className = "harness-menu composer-panel";
  panel.hidden = true;
  panel.role = "dialog";
  panel.id = "harnessMenu";
  document.body.append(panel);
  let phase: MenuPhase = "ready";
  let generation = 0;
  let menuRevision = 0;
  let bound = false;
  let identity: string | null = null;

  function close() {
    menuRevision++;
    phase = "ready";
    panel.hidden = true;
    restoreSessionMenu(panel);
    trigger.setAttribute("aria-expanded", "false");
  }
  function read() {
    const view = options.read();
    if (identity !== view.identity) {
      if (identity !== null) notices.removePersistentError(switchNotice);
      if (!panel.hidden) close();
      identity = view.identity;
      generation++;
    }
    return view;
  }
  function capture() {
    read();
    const captured = generation;
    return () => !lifetime.signal.aborted && (read(), captured === generation);
  }
  function refresh() {
    if (!panel.hidden) render();
  }
  function sync() {
    const { visible, busy, blocked, catalog, runtimeId, switchingId, pending } = read();
    const value = catalog?.runtimes.find((entry) => entry.id === (runtimeId || catalog.defaultRuntimeId));
    const switching = catalog?.runtimes.find((entry) => entry.id === switchingId);
    const label = pending
      ? t("common.loading")
      : busy && switching
        ? `${switching.name} · ${t("harness.switching")}`
        : (value?.name ?? t("harness.select"));
    trigger.hidden = !visible;
    if (!visible && !panel.hidden) close();
    trigger.disabled = busy || blocked || !!pending;
    if (pending && !panel.hidden) close();
    if (model) model.hidden = !!pending;
    trigger.setAttribute("aria-busy", String(busy || !!pending));
    trigger.title = t("harness.select");
    trigger.setAttribute("aria-label", `${t("harness.select")} · ${label}`);
    setMessageHtml(
      trigger,
      `${codexIcon("plug")}<span class="harness-label">${escapeHtml(label)}</span>${codexIcon("chevronDown")}`,
    );
  }
  function render(next = phase) {
    const { catalog, runtimeId, switchingId, busy, scope } = read();
    phase = next;
    const choices = catalog?.runtimes.filter((entry) => entry.enabled) ?? [];
    const status =
      next === "loading"
        ? "common.loadingModels"
        : next === "error"
          ? "harness.errorUnavailable"
          : choices.length
            ? null
            : "harness.empty";
    setMessageHtml(
      panel,
      `<header class="composer-panel-heading"><h2>${escapeHtml(t("harness.select"))}</h2><button class="composer-panel-action" type="button" data-harness-close aria-label="${escapeHtml(t("common.close"))}">${codexIcon("x")}</button></header><div class="harness-options">${choices
        .map((runtime) => runtimeChoice(runtime, t, busy, switchingId, runtimeId || catalog?.defaultRuntimeId))
        .join(
          "",
        )}${status ? `<p class="harness-hint" role="status">${escapeHtml(t(status))}</p>` : ""}${next === "error" ? `<button type="button" class="composer-settings-row" data-harness-retry>${escapeHtml(t("sessions.retryLoadingModels"))}</button>` : ""}</div><p class="harness-hint">${escapeHtml(t(scope === "creation" ? "creation.nextRoundSettings" : "harness.handoffHint"))}</p>`,
    );
    panel.querySelector<HTMLButtonElement>("[data-harness-close]")!.onclick = () => {
      close();
      trigger.focus({ preventScroll: true });
    };
    const retry = panel.querySelector<HTMLButtonElement>("[data-harness-retry]");
    if (retry) retry.onclick = () => void refreshCreation();
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-harness-select]")) {
      const id = button.dataset.harnessSelect!;
      button.onpointerenter = button.onfocus = () => options.warm(id);
      button.onclick = () => {
        const current = capture();
        void options.choose(id).catch((error) => {
          if (current()) notices.addPersistentError(error, { key: switchNotice });
        });
      };
    }
  }
  async function refreshCreation() {
    const current = capture();
    const revision = ++menuRevision;
    render("loading");
    const result = await options.loadCreation().then(
      () => "ready" as const,
      () => "error" as const,
    );
    if (!current() || revision !== menuRevision || panel.hidden) return;
    render(result);
    panel
      .querySelector<HTMLButtonElement>(result === "ready" ? "[data-harness-select]" : "[data-harness-retry]")
      ?.focus();
  }
  function bind() {
    if (bound) return;
    bound = true;
    const { signal } = lifetime;
    trigger.addEventListener(
      "click",
      () => {
        if (!panel.hidden) return close();
        const { scope, catalog } = read();
        const waiting = scope === "creation" && !catalog;
        render(waiting ? "loading" : "ready");
        panel.hidden = false;
        mountSessionMenu(panel, trigger, close);
        trigger.setAttribute("aria-expanded", "true");
        if (waiting) void refreshCreation();
        else
          (
            panel.querySelector<HTMLButtonElement>("[data-harness-select]") ??
            panel.querySelector<HTMLButtonElement>("[data-harness-close]")
          )?.focus();
      },
      { signal },
    );
    bindMenuDismiss(panel, trigger, close, signal);
    document.addEventListener(
      "click",
      (event) => {
        if (!panel.hidden && !event.composedPath().includes(trigger) && !event.composedPath().includes(panel)) close();
      },
      { signal },
    );
  }
  return {
    bind,
    sync,
    close,
    capture,
    refresh,
    resolved: () => notices.removePersistentError(switchNotice),
    refreshCreation() {
      if (!panel.hidden && read().scope === "creation") void refreshCreation();
    },
    discovered(scope: HarnessCatalogScope, runtime: HarnessRuntimeView) {
      const view = read();
      if (view.busy || panel.hidden || scope !== view.scope) return;
      const status = panel.querySelector(`[data-harness-select="${CSS.escape(runtime.id)}"] small`);
      if (status)
        status.textContent = t(`harness.${runtime.status}`) + (runtime.isDefault ? ` · ${t("harness.default")}` : "");
    },
    destroy() {
      lifetime.abort();
      close();
      notices.removePersistentError(switchNotice);
      panel.remove();
    },
  };
}

function runtimeChoice(
  runtime: HarnessRuntimeView,
  t: Translate,
  busy: boolean,
  switchingId: string,
  selectedId: string | undefined,
) {
  const switching = busy && switchingId === runtime.id;
  return `<button type="button" class="composer-settings-row" data-harness-select="${escapeHtml(runtime.id)}" ${busy ? "disabled" : ""}><span><strong>${escapeHtml(runtime.name)}</strong><small${switching ? ' role="status"' : ""}>${escapeHtml(t(switching ? "harness.switching" : `harness.${runtime.status}`))}${runtime.isDefault ? ` · ${escapeHtml(t("harness.default"))}` : ""}</small></span>${runtime.id === selectedId ? codexIcon("check") : ""}</button>`;
}

type PickerOptions = Parameters<typeof createHarnessRuntimePicker>[0];

interface RuntimeControlsContext {
  session: string;
  active: StateReader<"harness">["active"];
  managedId: string | null;
  conversationRuntimeId: string | undefined;
  creationKey: string | null;
  creation: HarnessCreationWorkspace | null;
}

type SwitchActions = Omit<
  Parameters<typeof createHarnessRuntimeSwitch>[0],
  "t" | "read" | "available" | "capture" | "close" | "resolved" | "discoverCreation"
>;

function runtimeControlSelection(value: RuntimeControlsContext) {
  const { creationKey, creation, session, conversationRuntimeId, active } = value;
  return {
    context: creationKey ?? session,
    scope: creationKey ? ("creation" as const) : ("conversation" as const),
    runtimeId: creationKey ? creation?.controls().runtimeId : conversationRuntimeId,
    running: creation
      ? creation.running || creation.sending
      : active?.turns?.some((turn) => turn.status === "inProgress") === true,
  };
}

/** The picker and switch use one routing context and release their own transient controls. */
export function createHarnessRuntimeControls(
  options: Pick<PickerOptions, "trigger" | "t"> & {
    notices: Pick<NoticesPort, "addPersistentError" | "removePersistentError" | "toast">;
    read(): RuntimeControlsContext;
    catalogs: HarnessRuntimeCatalogs;
    switchActions: SwitchActions;
  },
) {
  const { catalogs, t, notices } = options;
  const selection = createHarnessRuntimeSwitch({
    ...options.switchActions,
    t,
    read() {
      const value = options.read();
      const { context, runtimeId, running } = runtimeControlSelection(value);
      return {
        context,
        runtimeId,
        running,
        creation: value.creation,
        managedId: value.managedId,
        native: value.active,
      };
    },
    available(id) {
      const { scope } = runtimeControlSelection(options.read());
      return catalogs.read(scope)?.runtimes.find((entry) => entry.id === id && entry.enabled);
    },
    capture: () => picker.capture(),
    resolved() {
      picker.resolved();
      notices.toast(t("harness.switched"));
    },
    close: () => picker.close(),
    discoverCreation: (id) => catalogs.discover("creation", id),
  });
  const picker = createHarnessRuntimePicker({
    trigger: options.trigger,
    t,
    notices,
    choose: selection.choose,
    warm(id) {
      const { scope, runtimeId } = runtimeControlSelection(options.read());
      if (selection.switchingId() || catalogs.discovering() || id === runtimeId) return;
      // Focus and hover can prepare discovery without submitting a conversation turn.
      void catalogs.discover(scope, id).catch(() => {});
    },
    loadCreation: () => catalogs.load("creation"),
    read() {
      const value = options.read();
      const { context, scope, runtimeId, running } = runtimeControlSelection(value);
      const catalog = catalogs.read(scope);
      const route = parseWorkbenchRoute();
      const switchingId = selection.switchingId();
      return {
        identity: JSON.stringify([route.page, route.id, scope, context, value.creation?.workspaceGeneration]),
        scope,
        catalog,
        runtimeId,
        busy: Boolean(switchingId),
        switchingId,
        pending:
          scope === "conversation" &&
          route.page === "task" &&
          !!harnessId(route.id) &&
          (value.active?.id !== route.id || !runtimeId),
        blocked: running,
        visible: value.creationKey
          ? value.creation?.key === value.creationKey
          : Boolean(catalog?.runtimes.length && (route.page === "new" || route.page === "task")),
      };
    },
  });
  return { picker, selection };
}
