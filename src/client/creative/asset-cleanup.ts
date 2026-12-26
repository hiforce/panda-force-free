import { reportFailure } from "../../shared/operation-diagnostics.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { CreativeAsset } from "../../shared/creative/assets.js";
import { escapeHtml as e } from "../../shared/html.js";
import type { DocumentModal } from "../documents/modal.js";
import { DocumentApiError } from "../documents/api.js";
import { errorText } from "../i18n/index.js";
import { creativeAssetsApi } from "./assets-api.js";
export async function monitorAssetCleanup(
  modal: DocumentModal,
  t: Translate,
  asset: CreativeAsset,
  changed: () => Promise<void>,
  controller: AbortController,
) {
  const { signal } = controller;
  let poll: ReturnType<typeof setTimeout> | undefined;
  signal.addEventListener("abort", () => clearTimeout(poll), { once: true });
  const closed = modal.form(
    asset.title,
    `<p data-asset-purge-notice role="status">${e(t(asset.state === "purged" ? "creative.assetPurgeComplete" : "creative.assetPurgePending"))}</p><p data-asset-purge-error role="status"></p><div class="creative-asset-actions" data-asset-purge-actions><button type="button" class="wb-button" data-asset-purge-check>${e(t("creative.assetPurgeCheck"))}</button><button type="button" class="wb-button" data-asset-purge-retry hidden>${e(t("creative.assetPurgeRetry"))}</button></div>`,
    t("documents.close"),
    async () => null,
  );
  void closed.then(() => {
    if (!signal.aborted) {
      controller.abort();
      clearTimeout(poll);
    }
  });
  let busy = false,
    polls = 0;
  const buttons = () => [...modal.element.querySelectorAll<HTMLButtonElement>("[data-asset-purge-actions] button")];
  const update = async (retry = false) => {
    if (busy || signal.aborted) return;
    busy = true;
    for (const button of buttons()) button.disabled = true;
    try {
      const value = await creativeAssetsApi.purge(asset, retry, signal);
      if (signal.aborted) return;
      const completed = value.status.state === "complete",
        notice = modal.element.querySelector<HTMLElement>("[data-asset-purge-notice]")!,
        error = modal.element.querySelector<HTMLElement>("[data-asset-purge-error]")!;
      notice.textContent = t(completed ? "creative.assetPurgeComplete" : "creative.assetPurgePending");
      error.textContent = !completed && value.status.code ? t("creative.assetPurgeFailed") : "";
      const actions = modal.element.querySelector<HTMLElement>("[data-asset-purge-actions]")!;
      actions.hidden = completed;
      if (completed) {
        clearTimeout(poll);
        await changed();
      } else if (++polls < 20)
        poll = setTimeout(() => {
          void update();
        }, 3000);
    } catch (reason) {
      if (signal.aborted) return;
      const error = modal.element.querySelector<HTMLElement>("[data-asset-purge-error]");
      if (error)
        error.textContent = errorText(
          reason instanceof DocumentApiError ? reason.payload : null,
          t,
          "documents.unavailable",
        );
    } finally {
      busy = false;
      if (!signal.aborted) for (const button of buttons()) button.disabled = false;
    }
  };
  try {
    const access = await creativeAssetsApi.capabilities(asset.project, signal);
    if (signal.aborted) return;
    if (!access.contribute) {
      modal.element.querySelector<HTMLElement>("[data-asset-purge-actions]")!.hidden = true;
      return;
    }
    const retry = modal.element.querySelector<HTMLButtonElement>("[data-asset-purge-retry]")!;
    retry.hidden = false;
    retry.onclick = () => {
      clearTimeout(poll);
      void update(true);
    };
    modal.element.querySelector<HTMLButtonElement>("[data-asset-purge-check]")!.onclick = () => {
      clearTimeout(poll);
      void update();
    };
    if (asset.state !== "purged") await update();
    else modal.element.querySelector<HTMLElement>("[data-asset-purge-actions]")!.hidden = true;
  } catch (error) {
    if (!signal.aborted) reportFailure("creative.asset-management", error);
    /* The last committed state remains readable when optional management capabilities fail. */
  }
}
