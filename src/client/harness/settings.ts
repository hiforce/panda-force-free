import type { HarnessCatalog, HarnessPingResult, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import { isRuntimeCreationScope } from "../../shared/harness/runtime-creation.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { closestElement, findElement } from "../core/dom.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { captureRuntimeDraft, renderHarnessSettings } from "./settings-view.js";
import { RuntimeSettingsDrafts } from "./settings-drafts.js";
import { harnessSettingsApi } from "./settings-api.js";
import { RuntimeCreationSession } from "./settings-creation.js";

interface MountedSettings {
  host: HTMLElement;
  lifetime: AbortController;
  catalog: HarnessCatalog | null;
  loadFailed: boolean;
  busy: boolean;
  testing?: string;
  message: string;
  creation: RuntimeCreationSession;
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
    };
    if (page.creation.pending && (this.drafts.selection === null || this.drafts.creating))
      this.drafts.create(page.creation.pending.draft);
    this.mounted = page;
    this.bind(page);
    this.localeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["lang"] });
    void this.load(page);
  }

  hide() {
    const page = this.mounted;
    if (!page) return;
    if (!page.busy) this.capture(page);
    this.mounted = undefined;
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

  private bind(page: MountedSettings) {
    const signal = page.lifetime.signal;
    page.host.addEventListener("click", (event) => this.click(page, event), { signal });
    page.host.addEventListener(
      "input",
      (event) => {
        if (!page.busy && closestElement(".harness-form", event.target)) this.capture(page);
      },
      { signal },
    );
    page.host.addEventListener(
      "change",
      (event) => {
        if (page.busy || !closestElement('select[name="model"]', event.target)) return;
        const edit = this.capture(page);
        if (edit?.runtime) this.drafts.changeModel(edit.runtime, edit.value);
        this.render(page);
      },
      { signal },
    );
    page.host.addEventListener(
      "submit",
      (event) => {
        if (!closestElement(".harness-form", event.target)) return;
        event.preventDefault();
        if (!page.busy) this.save(page);
      },
      { signal },
    );
  }

  private click(page: MountedSettings, event: MouseEvent) {
    const button = closestElement("button", event.target);
    if (!button || button.disabled || page.busy) return;
    const { runtimeId, harnessPing } = button.dataset;
    if (runtimeId) return this.select(page, runtimeId);
    if (harnessPing) return void this.ping(page, harnessPing);
    if (button.matches("[data-harness-add]")) {
      this.drafts.create(page.creation.pending?.draft);
      page.message = "";
      return this.render(page);
    }
    if (button.matches("[data-harness-back]")) return this.select(page, null);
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
    this.drafts.selection = runtime;
    page.message = "";
    this.render(page);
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

  private async remove(page: MountedSettings, runtime: HarnessRuntimeView) {
    if (runtime.isDefault) return;
    const confirmed = await confirmAction({
      title: "harness.remove",
      message: "harness.removeConfirm",
      values: { name: runtime.name },
      confirmText: "harness.remove",
      cancelText: "common.cancel",
      signal: page.lifetime.signal,
      returnFocus: () => (page === this.mounted ? findElement("button[data-harness-remove]", page.host) : null),
    });
    if (!confirmed || this.drafts.selection !== runtime.id) return;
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
