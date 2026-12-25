import type { HarnessCatalog, HarnessPingResult, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { isRuntimeCreationScope } from "../../shared/harness/runtime-creation.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { closestElement, findElement } from "../core/dom.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { createAnchoredMenu } from "../ui/anchored-menu.js";
import { captureRuntimeDraft, renderHarnessSettings } from "./settings-view.js";
import { RuntimeSettingsDrafts } from "./settings-drafts.js";
import { harnessSettingsApi } from "./settings-api.js";
import { RuntimeCreationSession } from "./settings-creation.js";
import {
  bindHarnessSettingsInteractions,
  bindHarnessMenuActions,
  toggleHarnessMenu,
  focusHarnessHeading,
  focusHarnessList,
} from "./settings-interactions.js";

interface MountedSettings {
  host: HTMLElement;
  lifetime: AbortController;
  catalog: HarnessCatalog | null;
  loadFailed: boolean;
  busy: boolean;
  testing?: string;
  message: string;
  creation: RuntimeCreationSession;
  menu: ReturnType<typeof createAnchoredMenu>;
}

/** Request IDs survive panel changes so an uncertain diagnostic has an explicit recovery action. */
class HarnessSettings {
  private readonly api;
  private readonly drafts = new RuntimeSettingsDrafts();
  private readonly receipts = new Map<string, { requestId?: string; result?: HarnessPingResult }>();
  private readonly localeObserver = new MutationObserver(() => this.redrawLocale());
  private mounted?: MountedSettings;
  private creationScope?: string;

  constructor(private readonly t: Translate) {
    this.api = harnessSettingsApi(t);
  }

  show(host: HTMLElement) {
    if (this.mounted?.host === host) return;
    this.hide();
    const page: MountedSettings = {
      host,
      lifetime: new AbortController(),
      catalog: null,
      loadFailed: false,
      busy: false,
      message: "",
      creation: new RuntimeCreationSession(globalThis.__pandaForceIdentityKey ?? "local", this.api, this.t),
      menu: createAnchoredMenu(),
    };
    if (page.creation.pending && (this.drafts.selection === null || this.drafts.creating))
      this.drafts.create(page.creation.pending.draft);
    this.mounted = page;
    bindHarnessSettingsInteractions(page, {
      click: (event) => this.click(page, event),
      capture: () => this.capture(page),
      render: () => this.render(page),
      save: () => this.save(page),
      discover: () => this.discover(page),
      drafts: this.drafts,
    });
    this.localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    void this.load(page);
  }

  hide() {
    const page = this.mounted;
    if (!page) return;
    if (!page.busy) this.capture(page);
    this.mounted = undefined;
    page.menu.dispose();
    page.lifetime.abort();
    this.localeObserver.disconnect();
  }

  private async load(page: MountedSettings) {
    page.loadFailed = false;
    page.message = "";
    this.render(page);
    try {
      const catalog = await this.api.catalog(page.lifetime.signal);
      if (page !== this.mounted) return;
      if (isRuntimeCreationScope(catalog.creationScope)) this.creationScope ??= catalog.creationScope;
      page.catalog = catalog;
    } catch (error) {
      if (page !== this.mounted) return;
      page.loadFailed = true;
      page.message = this.errorText(error);
    }
    this.render(page);
  }

  private errorText(error: unknown) {
    return error instanceof Error ? error.message : this.t("harness.errorUnavailable");
  }

  private render(page: MountedSettings) {
    page.menu.close();
    renderHarnessSettings(page.host, this.t, {
      catalog: page.catalog,
      edit: this.drafts.edit(page.catalog),
      busy: page.busy,
      message: page.message,
      loadFailed: page.loadFailed,
      pendingCreation: !!page.creation.pending,
      ping: (id) => ({
        testing: page.testing === id,
        recover: !!this.receipts.get(id)?.requestId,
        result: this.receipts.get(id)?.result,
      }),
    });
    bindHarnessMenuActions(page.host, (event) => this.click(page, event));
  }

  private redrawLocale() {
    const page = this.mounted;
    if (!page) return;
    if (!page.busy) this.capture(page);
    this.render(page);
  }

  private capture(page: MountedSettings) {
    const edit = this.drafts.edit(page.catalog);
    if (edit && !(this.drafts.creating && page.creation.pending)) captureRuntimeDraft(page.host, edit.value);
    return edit;
  }

  private discovery?: AbortController;
  private discover(page: MountedSettings) {
    this.discovery?.abort();
    this.drafts.preview = undefined;
    this.drafts.loading = this.drafts.failed = undefined;
    const edit = this.drafts.edit(page.catalog);
    if (!edit || edit.runtime || page.creation.pending) return;
    const id = edit.value.profileId;
    const profile = page.catalog?.profiles.find((p) => p.id === id);
    if (!profile || profile.modelConnectorProtocol) return;
    const controller = (this.discovery = new AbortController());
    this.drafts.loading = id;
    const signal = AbortSignal.any([controller.signal, page.lifetime.signal]);
    void this.api
      .preview(id, signal)
      .then((result) => {
        if (!signal.aborted && result.profileId === id) this.drafts.preview = result;
      })
      .catch(() => {
        if (!signal.aborted) this.drafts.failed = id;
      })
      .finally(() => {
        if (signal.aborted || page !== this.mounted) return;
        this.drafts.loading = undefined;
        if (!this.drafts.creating || page.busy || page.creation.pending) return;
        const active = document.activeElement;
        const name = active instanceof HTMLInputElement && active.name === "runtimeName" ? active : null;
        const pos = name?.selectionStart;
        this.capture(page);
        this.render(page);
        if (name) {
          const field = page.host.querySelector<HTMLInputElement>('[name="runtimeName"]');
          field?.focus({ preventScroll: true });
          if (pos != null) field?.setSelectionRange(pos, pos);
        }
      });
  }

  private click(page: MountedSettings, event: MouseEvent) {
    const button = closestElement("button", event.target);
    if (!button || button.disabled || page.busy) return;
    const { runtimeId, runtimeEdit, harnessPing, harnessToggle, harnessDelete, harnessMore } = button.dataset;
    if (harnessMore) return toggleHarnessMenu(page.host, page.menu, button, harnessMore);
    if (harnessToggle || harnessDelete) {
      page.menu.close(true);
      const runtime = page.catalog?.runtimes.find((item) => item.id === (harnessToggle || harnessDelete));
      if (!runtime || runtime.isDefault) return;
      if (harnessDelete) return void this.remove(page, runtime, true);
      return void this.operate(page, async () => {
        const catalog = await this.api.setEnabled(runtime, !runtime.enabled);
        return () => this.updated(page, catalog, runtime.id, "harness.saved");
      });
    }
    if (runtimeId || runtimeEdit) return this.select(page, (runtimeId || runtimeEdit)!);
    if (harnessPing) return void this.ping(page, harnessPing);
    if (button.matches("[data-preview-retry]")) {
      this.capture(page);
      this.discover(page);
      this.render(page);
      return;
    }
    if (button.matches("[data-harness-add]")) {
      this.drafts.create(page.creation.pending?.draft);
      this.discover(page);
      page.message = "";
      this.render(page);
      focusHarnessHeading(page.host);
      return;
    }
    if (button.matches("[data-harness-cancel]") && !(this.drafts.creating && page.creation.pending)) {
      const previous = this.drafts.selection;
      if (previous !== null) this.drafts.committed(previous);
      page.message = "";
      this.render(page);
      return focusHarnessList(page.host, previous);
    }
    if (button.matches("[data-harness-back], [data-harness-cancel]")) return this.select(page, null);
    if (button.matches("[data-harness-retry]")) return void this.load(page);
    const runtime = this.drafts.runtime(page.catalog);
    if (!runtime) return;
    if (button.matches("[data-harness-remove]")) return void this.remove(page, runtime);
    if (button.matches("[data-harness-probe]")) {
      this.capture(page);
      void this.operate(page, async () => {
        const catalog = await this.api.probe(runtime);
        return () => {
          page.catalog = catalog;
        };
      });
    }
  }

  private select(page: MountedSettings, runtime: string | null) {
    this.capture(page);
    const previous = this.drafts.selection;
    this.discovery?.abort();
    this.drafts.loading = this.drafts.failed = undefined;
    this.drafts.selection = runtime;
    page.message = "";
    this.render(page);
    const selected = this.drafts.runtime(page.catalog);
    if (selected?.enabled && !selected.models.length && selected.status === "unknown") {
      void this.operate(page, async () => {
        const catalog = await this.api.probe(selected);
        return () => {
          page.catalog = catalog;
        };
      });
    }
    if (runtime) focusHarnessHeading(page.host);
    else focusHarnessList(page.host, previous);
  }

  private async operate(page: MountedSettings, run: () => Promise<() => void>, finish?: () => void) {
    if (page !== this.mounted || page.busy) return;
    page.busy = true;
    page.message = "";
    this.render(page);
    try {
      const apply = await run();
      if (page === this.mounted) apply();
    } catch (error) {
      if (page === this.mounted) page.message = this.errorText(error);
    } finally {
      if (page === this.mounted) {
        page.busy = false;
        page.testing = undefined;
        this.render(page);
        finish?.();
      }
    }
  }

  private ping(page: MountedSettings, id: string) {
    const last = this.receipts.get(id);
    const requestId = last?.requestId ?? crypto.randomUUID();
    this.receipts.set(id, { ...last, requestId });
    page.testing = id;
    return this.operate(
      page,
      async () => {
        const result = await this.api.ping(id, requestId);
        const updated = page === this.mounted ? await this.api.catalog(page.lifetime.signal).catch(() => null) : null;
        return () => {
          this.receipts.set(id, { result });
          if (updated) page.catalog = updated;
        };
      },
      () => findElement(`button[data-harness-ping="${CSS.escape(id)}"]`, page.host)?.focus(),
    );
  }

  private async remove(page: MountedSettings, runtime: HarnessRuntimeView, fromList = false) {
    if (runtime.isDefault) return;
    const confirmed = await confirmAction({
      title: "harness.remove",
      message: "harness.removeConfirm",
      values: { name: runtime.name },
      confirmText: "harness.remove",
      cancelText: "common.cancel",
      signal: page.lifetime.signal,
      returnFocus: () =>
        page === this.mounted
          ? findElement(
              fromList ? `button[data-harness-more="${CSS.escape(runtime.id)}"]` : "button[data-harness-remove]",
              page.host,
            )
          : null,
    });
    if (
      !confirmed ||
      page !== this.mounted ||
      (fromList ? this.drafts.selection !== null : this.drafts.selection !== runtime.id)
    )
      return;
    await this.operate(page, async () => {
      const catalog = await this.api.remove(runtime);
      return () => this.updated(page, catalog, runtime.id, "harness.removed");
    });
  }

  private save(page: MountedSettings) {
    const selection = this.drafts.selection;
    const edit = this.capture(page);
    if (selection === null || !edit) return;
    const submitted = { ...edit.value };
    void this.operate(page, async () => {
      if (edit.runtime) {
        const catalog = await this.api.update(submitted, edit.runtime);
        return () => this.updated(page, catalog, selection, "harness.saved");
      }
      const result = await page.creation.submit(submitted, this.creationScope, page.lifetime.signal);
      return () => {
        if (!result) {
          this.drafts.create(page.creation.pending?.draft);
          return;
        }
        page.creation.settle(result.receipt.operationId);
        this.updated(page, result.catalog, selection, "harness.saved");
      };
    });
  }

  private updated(
    page: MountedSettings,
    catalog: HarnessCatalog,
    selection: Exclude<RuntimeSettingsDrafts["selection"], null>,
    message: "harness.removed" | "harness.saved",
  ) {
    page.catalog = catalog;
    this.drafts.committed(selection);
    page.message = this.t(message);
    window.dispatchEvent(new Event("panda-force:harness-runtimes-updated"));
  }
}

export function createHarnessSettings(t: Translate) {
  const settings = new HarnessSettings(t);
  return { show: (host: HTMLElement) => settings.show(host), hide: () => settings.hide() };
}
