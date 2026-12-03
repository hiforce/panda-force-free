import type { MemoryArchiveImport } from "../../shared/project-memory/archive.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import type { runtimeRequest } from "../runtime-access/request.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { bindMemoryMaterialList, bindMemoryNativeCopies, memoryMaterialList } from "./memory-package-materials.js";
import { memoryPackageReader } from "./memory-package-reader.js";

interface ReceiptsOptions {
  api: ReturnType<typeof runtimeRequest>;
  path: string;
  project: string;
  t: Translate;
  busy(): boolean;
  run(work: () => Promise<void>): Promise<void>;
  changed(): void;
  withdrawn(): void;
}

/** Receipt reads and references belong to the currently open package dialog. */
export function memoryPackageReceipts(dialog: HTMLDialogElement, signal: AbortSignal, options: ReceiptsOptions) {
  const { api, path, project, t, busy, run, changed, withdrawn } = options;
  const details = dialog.querySelector<HTMLDetailsElement>("details")!;
  const history = details.querySelector<HTMLElement>("[data-memory-package-history]")!;
  const m = (id: MessageId) => messageHtml(id, {}, t);
  let request = 0;
  let receipts: MemoryArchiveImport[] = [];

  function render(items: MemoryArchiveImport[]) {
    if (!items.length) {
      setMessageHtml(history, `<p>${m("projects.memoryPackageNoImports")}</p>`);
      return;
    }
    const dates = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: "medium", timeStyle: "short" });
    const hint = items.some((item) => !item.withdrawn && item.materials?.length)
      ? `<p class="memory-native-copy-hint">${m("projects.memoryNativeCopyHint")}</p>`
      : "";
    const rows = items
      .map((item) => {
        const button = item.withdrawn
          ? `<span>${m("projects.memoryPackageWithdrawn")}</span>`
          : `<button type="button" class="wb-button" data-package-withdraw="${escape(item.packageId)}">${m("projects.memoryPackageWithdraw")}</button>`;
        const materials = item.withdrawn
          ? ""
          : memoryMaterialList(t, item.materials ?? [], {
              path,
              packageId: item.packageId,
              destination: { project, copies: item.copies },
            });
        return `<li><div><strong>${m("projects.memoryPackageSource")}</strong> <code data-i18n-ignore>${escape(item.packageId.slice(0, 8))}</code><br>
          <time>${escape(dates.format(item.importedAt))}</time></div>${button}${materials}</li>`;
      })
      .join("");
    setMessageHtml(history, `${hint}<ul class="memory-package-imports">${rows}</ul>`);
  }
  async function refresh() {
    const revision = ++request;
    history.textContent = t("common.pageLoading");
    try {
      const items = await api<MemoryArchiveImport[]>(path + "memory-import", "GET", undefined, signal);
      if (signal.aborted || revision !== request) return;
      receipts = items;
      render(items);
    } catch (error) {
      if (!signal.aborted && revision === request)
        history.textContent = error instanceof Error ? error.message : t("harness.errorUnavailable");
    }
  }
  details.ontoggle = () => {
    if (details.open) void refresh();
  };
  bindMemoryMaterialList(
    history,
    (id) => receipts.find((item) => item.packageId === id && !item.withdrawn)?.materials,
    memoryPackageReader(dialog, path, t, signal),
    signal,
  );
  bindMemoryNativeCopies(history, project, path, t, signal);
  history.onclick = async (event) => {
    const target =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-package-withdraw]") : null;
    if (!target || busy() || signal.aborted) return;
    if (
      !(await confirmAction({
        title: "projects.memoryPackageWithdraw",
        message: "projects.memoryPackageWithdrawHint",
        confirmText: "projects.memoryPackageWithdraw",
        cancelText: "common.cancel",
        returnFocus: target,
        signal,
      }))
    )
      return;
    void run(async () => {
      await api(path + "memory-import-withdraw", "POST", { packageId: target.dataset.packageWithdraw }, signal);
      if (signal.aborted) return;
      changed();
      withdrawn();
      await refresh();
    });
  };
  return {
    async reveal() {
      if (details.open) await refresh();
      else details.open = true;
    },
  };
}
