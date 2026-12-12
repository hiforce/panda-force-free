import { originalStorageKinds, type OriginalStorageKind } from "../../shared/storage/contracts.js";
import { creativeKindMessages } from "../../shared/creative/file-types.js";
import {
  isObjectStorageConnection,
  storageToolsPath,
  type RegisteredStorageConnection,
  type StorageProviderDescriptor,
} from "../../shared/storage/connection-catalog.js";
import { connectionSupportsCapability, formatStorageProviderLabel } from "../storage-connections/providers.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as e } from "../../shared/html.js";
import { setMessageHtml } from "../i18n/index.js";

export interface OriginalStorageForm {
  kinds: OriginalStorageKind[];
  profileId: string;
}
export const emptyOriginalStorageForm = (): OriginalStorageForm => ({
  kinds: ["image", "video"],
  profileId: "",
});
export function readOriginalStorageForm(root: HTMLElement, previous: OriginalStorageForm): OriginalStorageForm {
  const destination = root.querySelector<HTMLSelectElement>('[data-storage-field="profileId"]');
  if (!destination) return previous;
  return {
    profileId: destination.value,
    kinds: [...root.querySelectorAll<HTMLInputElement>("[data-storage-kind]:checked")].map(
      (control) => control.dataset.storageKind as OriginalStorageKind,
    ),
  };
}
export function originalStorageHtml(
  t: Translate,
  connections: RegisteredStorageConnection[] | null,
  form: OriginalStorageForm,
  pending: boolean,
  retry: boolean,
  providerCatalog?: readonly StorageProviderDescriptor[],
) {
  const locale = typeof document !== "undefined" ? document.documentElement.lang : "en";
  const targets =
    connections?.filter(
      (row) =>
        isObjectStorageConnection(row) && connectionSupportsCapability(row, "object-read-write", providerCatalog),
    ) ?? [];
  const hasBrowseOnly =
    connections?.some((row) => !connectionSupportsCapability(row, "object-read-write", providerCatalog)) ?? false;
  const knownChoice = targets.some((row) => row.id === form.profileId);
  return `<section class="original-storage-settings"><header class="original-storage-heading"><div><h2 tabindex="-1" data-storage-title>${e(t("storage.placementTitle"))}</h2><p>${e(t("storage.originalsIntro"))}</p></div><button type="button" class="wb-button" data-storage-action="reload">${e(t("storage.reload"))}</button></header>
    <p class="original-storage-notice" data-storage-notice role="status" aria-live="polite"></p>
    <div class="original-storage-recovery" ${pending ? "" : "hidden"}><p>${e(t("storage.unknownSave"))}</p><div class="original-storage-actions"><button type="button" data-storage-action="check" class="wb-button">${e(t("storage.checkSave"))}</button>${retry ? `<button type="button" class="wb-button" data-storage-action="retry">${e(t("storage.retrySave"))}</button>` : ""}<button type="button" class="wb-button" data-storage-action="current">${e(t("storage.useCurrent"))}</button></div></div>
    <div data-storage-configuration ${connections ? "" : "hidden"}><form class="wb-form original-storage-placement" data-storage-form="placement"><fieldset data-storage-fields>
      <div class="original-storage-target">
        <label class="wb-field"><span>${e(t("storage.destination"))}</span><select data-storage-field="profileId" name="pf-original-profileId">
          <option value="" ${!form.profileId ? "selected" : ""}>${e(t("storage.local"))}</option>
          ${form.profileId && !knownChoice ? `<option value="${e(form.profileId)}" selected>${e(t("storage.missingDestination"))}</option>` : ""}
          ${targets.map((row) => `<option value="${e(row.id)}" ${row.id === form.profileId ? "selected" : ""} data-i18n-ignore>${e(row.name)} · ${e(formatStorageProviderLabel(row.provider, t, locale, providerCatalog))}</option>`).join("")}
        </select></label>
        <a class="wb-button" href="${storageToolsPath}">${e(t("storage.manageConnections"))}</a>
      </div>
      ${targets.length ? "" : `<p class="original-storage-hint">${e(t("storage.addDestinationHint"))}</p>`}
      <div class="original-storage-s3" data-storage-s3 ${form.profileId ? "" : "hidden"}><fieldset>
        <legend>${e(t("storage.destinationKinds"))}</legend>
        <div class="original-storage-kinds">${originalStorageKinds.map((kind) => `<label class="wb-choice"><input type="checkbox" data-storage-kind="${kind}" name="pf-original-kind-${kind}" ${form.kinds.includes(kind) ? "checked" : ""}><span>${e(t(kind === "project-memory-package" ? "storage.projectMemoryPackages" : creativeKindMessages[kind]))}</span></label>`).join("")}</div>
        <p class="original-storage-hint">${e(t("storage.otherKindsLocal"))}</p>
      </fieldset></div>
      <div class="original-storage-actions">
        <button type="submit" class="wb-button primary" data-storage-save>${e(t("storage.savePlacement"))}</button>
        <p class="original-storage-inline-notice" data-storage-inline-notice aria-hidden="true"></p>
      </div>
    </fieldset></form></div>
    ${hasBrowseOnly ? `<p class="original-storage-hint">${e(t("storage.drivePlacementHint"))}</p>` : ""}
  </section>`;
}

interface StorageSettingsViewState {
  form: OriginalStorageForm;
  connections: RegisteredStorageConnection[] | null;
  providerCatalog?: readonly StorageProviderDescriptor[];
  pending: boolean;
  canRetry: boolean;
  busy: boolean;
  hasSettings: boolean;
  feedbackAtSubmit: boolean;
  notice: MessageId | null;
  refreshNotice: MessageId | null;
}

type StorageViewAction = "reload" | "current" | "check" | "retry";

export function createOriginalStorageView(host: HTMLElement, t: Translate) {
  const get = <T extends HTMLElement>(selector: string) => host.querySelector<T>(selector);
  function paintNotice({ notice, refreshNotice, feedbackAtSubmit, pending }: StorageSettingsViewState) {
    const target = get("[data-storage-notice]");
    const inline = get("[data-storage-inline-notice]");
    const hasInline = feedbackAtSubmit && !pending;
    const message = [notice, refreshNotice].flatMap((key) => (key ? [t(key)] : [])).join(" ");
    if (target) {
      target.textContent = message;
      target.classList.toggle("sr-only", hasInline);
    }
    if (inline) inline.textContent = hasInline ? message : "";
  }
  function controls({ busy, pending, hasSettings, connections, canRetry }: StorageSettingsViewState) {
    for (const fieldset of host.querySelectorAll<HTMLFieldSetElement>("[data-storage-fields]"))
      fieldset.disabled = busy || pending || !hasSettings || !connections;
    for (const button of host.querySelectorAll<HTMLButtonElement>("[data-storage-action]")) button.disabled = busy;
    host.setAttribute("aria-busy", String(busy));
    const save = get<HTMLButtonElement>("[data-storage-save]");
    if (save) save.textContent = t(busy && canRetry ? "storage.saving" : "storage.savePlacement");
  }
  return {
    host,
    read: (form: OriginalStorageForm) => readOriginalStorageForm(host, form),
    paintNotice,
    controls,
    revealFeedback({ notice, pending, feedbackAtSubmit }: StorageSettingsViewState) {
      if (!notice) return;
      const active = document.activeElement;
      if (active && active !== document.body && !host.contains(active)) return;
      const target =
        (!pending && feedbackAtSubmit ? get("[data-storage-inline-notice]") : null) ?? get("[data-storage-notice]");
      target?.scrollIntoView({ block: "nearest" });
      if (active === document.body)
        get<HTMLButtonElement>(pending ? '[data-storage-action="check"]' : "[data-storage-save]")?.focus({
          preventScroll: true,
        });
    },
    render(state: StorageSettingsViewState) {
      const active = document.activeElement;
      const key =
        active instanceof HTMLElement && host.contains(active)
          ? (active.dataset.storageField ?? active.dataset.storageAction ?? active.dataset.storageKind)
          : undefined;
      const { connections, form, pending, canRetry, providerCatalog } = state;
      setMessageHtml(host, originalStorageHtml(t, connections, form, pending, canRetry, providerCatalog));
      paintNotice(state);
      controls(state);
      if (key)
        get(`[data-storage-field="${key}"],[data-storage-action="${key}"],[data-storage-kind="${key}"]`)?.focus({
          preventScroll: true,
        });
    },
    listen(
      signal: AbortSignal,
      readDraft: () => OriginalStorageForm,
      submit: () => void,
      commands: Record<StorageViewAction, () => void>,
    ) {
      host.addEventListener("input", readDraft, { signal });
      host.addEventListener(
        "change",
        (event) => {
          const form = readDraft();
          if (event.target instanceof HTMLElement && event.target.dataset.storageField === "profileId") {
            const kinds = get("[data-storage-s3]");
            if (kinds) kinds.hidden = !form.profileId;
          }
        },
        { signal },
      );
      host.addEventListener(
        "submit",
        (event) => {
          if (!(event.target instanceof HTMLFormElement) || !event.target.dataset.storageForm) return;
          event.preventDefault();
          submit();
        },
        { signal },
      );
      host.addEventListener(
        "click",
        (event) => {
          const action =
            event.target instanceof Element
              ? event.target.closest<HTMLElement>("[data-storage-action]")?.dataset.storageAction
              : undefined;
          if (action && Object.hasOwn(commands, action)) commands[action as StorageViewAction]();
        },
        { signal },
      );
    },
  };
}
