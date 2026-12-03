import type { Translate } from "../../shared/i18n/messages.js";
import {
  legacyMemoryPath,
  type MemoryLegacySessionView,
  type MemorySessionDetail,
  type MemorySessionPolicy,
} from "../../shared/project-memory/contracts.js";
import { codexIcon } from "../core/codex-icons.js";
import { conversationsPath } from "../harness/api.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { createMemoryPackages } from "../projects/memory-packages.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { mountMemoryDetails } from "./memory-dialog-details.js";
import { mountMemoryPolicy } from "./memory-dialog-policy.js";
import { mountLegacyMemoryForm, renderLegacyRecords } from "./memory-legacy.js";

export type SessionMemoryPage = "details" | "settings" | "history" | "legacy-save" | "legacy-details";

function memoryDialog(t: Translate, tab: SessionMemoryPage) {
  const modal = new ModalDialog("session-dialog session-memory-dialog", { id: "sessionMemoryDialog" });
  modal.element.setAttribute("aria-labelledby", "sessionMemoryTitle");
  const title =
    tab === "settings"
      ? "sessions.memorySettings"
      : tab === "legacy-save"
        ? "sessions.memoryManualSave"
        : "sessions.memoryView";
  setMessageHtml(
    modal.element,
    `<header class="session-dialog-heading">
        <h2 id="sessionMemoryTitle" tabindex="-1">${messageHtml(title, {}, t)}</h2>
        <button type="button" class="icon-button" data-close-memory ${messageAttributes("aria-label", "common.close", {}, t)}>${codexIcon("x")}</button>
       </header>
       <div class="session-dialog-body"><p data-session-memory-status role="status" tabindex="-1"></p>
        <button type="button" class="wb-button" data-memory-load-retry hidden>${messageHtml("common.retry", {}, t)}</button>
        <div data-session-memory-body></div>
       </div>`,
  );
  return modal;
}

export function createSessionMemory(t: Translate) {
  const transport = runtimeRequest(t);
  const materialReader = createMemoryPackages(t);
  let active: ((restoreFocus?: boolean) => void) | undefined;

  function show(id: string, projectId: string, tab: SessionMemoryPage, trigger: HTMLElement, changed?: () => void) {
    active?.(false);
    const modal = memoryDialog(t, tab);
    const dialog = modal.element;
    const life = new AbortController();
    const { signal } = life;
    const status = dialog.querySelector<HTMLElement>("[data-session-memory-status]")!;
    const body = dialog.querySelector<HTMLElement>("[data-session-memory-body]")!;
    const loadRetry = dialog.querySelector<HTMLButtonElement>("[data-memory-load-retry]")!;
    const url = (tab.startsWith("legacy-") ? legacyMemoryPath : conversationsPath + "/") + encodeURIComponent(id);
    const request: typeof transport = (path, method = "GET", data, cancellation = signal, uncertain) =>
      transport(
        path,
        method,
        data,
        method === "GET" ? AbortSignal.any([cancellation, AbortSignal.timeout(15000)]) : cancellation,
        uncertain,
      );
    const showError = (error: unknown) => {
      if (!signal.aborted) status.textContent = error instanceof Error ? error.message : t("harness.errorUnavailable");
    };
    const dismiss = (restoreFocus = true) => {
      if (active !== dismiss) return;
      active = undefined;
      life.abort();
      materialReader.close();
      modal.close();
      dialog.remove();
      if (restoreFocus) modal.restoreFocus();
    };

    let loading = false;
    async function load() {
      if (loading || signal.aborted) return;
      loading = true;
      loadRetry.hidden = true;
      status.textContent = t("common.pageLoading");
      try {
        switch (tab) {
          case "legacy-save":
            mountLegacyMemoryForm({ host: body, status, url, signal, request, t, changed });
            break;
          case "legacy-details": {
            const { entries } = await request<MemoryLegacySessionView>(url);
            if (!signal.aborted) renderLegacyRecords(body, entries, t);
            break;
          }
          case "settings": {
            const settings = await request<MemorySessionPolicy>(url + "/memory-policy");
            if (!signal.aborted)
              mountMemoryPolicy({ settings, body, status, url, t, request, signal, changed, showError });
            break;
          }
          default: {
            const detail = await request<MemorySessionDetail>(url + "/memory");
            if (signal.aborted) break;
            const backfill = mountMemoryDetails({
              detail,
              body,
              id,
              projectId,
              url,
              t,
              request,
              signal,
              showMaterial: materialReader.showMaterial,
              dismiss,
              changed,
              showError,
            });
            if (tab === "history") backfill.open = true;
          }
        }
        if (!signal.aborted) status.textContent = "";
      } catch (error) {
        if (!signal.aborted) {
          loadRetry.hidden = false;
          showError(error);
        }
      } finally {
        loading = false;
      }
    }

    loadRetry.onclick = () => void load();
    dialog.querySelector<HTMLButtonElement>("[data-close-memory]")!.onclick = () => dismiss();
    modal.interceptCancel(() => dismiss());
    dialog.addEventListener("close", () => dismiss(), { once: true });
    active = dismiss;
    modal.show({ returnFocus: trigger, initialFocus: dialog.querySelector<HTMLElement>("h2")! });
    void load();
  }

  return { close: () => active?.(), show };
}
