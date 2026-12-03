import type { MemoryMaterialHit } from "../../shared/project-memory/materials.js";
import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { MemoryArchiveImport } from "../../shared/project-memory/archive.js";
import { keySettingsPath, listEncryptionKeys, type KeyBackup } from "../encryption-keys/key-store.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { downloadMemoryPackage } from "./memory-package-transfer.js";
import { bindMemoryMaterialList, memoryMaterialPicker, memoryMaterialList } from "./memory-package-materials.js";
import { memoryCitationEditor } from "./memory-package-citation-editor.js";
import { memoryPackageReader } from "./memory-package-reader.js";
import { attachMemoryPackageImport } from "./memory-package-import.js";
import { memoryPackageImportHtml } from "./memory-package-import-view.js";

export function memoryPackageSources(
  t: Translate,
  packages: readonly string[] = [],
  entry?: Pick<MemoryEntry, "key" | "scope">,
) {
  return packages
    .map((id) => {
      const label = `${messageHtml("projects.memoryPackageSource", {}, t)} <code data-i18n-ignore>${escape(id.slice(0, 8))}</code>`;
      return entry
        ? `<li><button type="button" class="memory-material-link" data-package-source="${escape(id)}" data-memory-key="${escape(entry.key)}" data-memory-scope="${escape(entry.scope)}" aria-haspopup="dialog">${label}</button></li>`
        : `<li>${label}</li>`;
    })
    .join("");
}

export function createMemoryPackages(t: Translate) {
  const api = runtimeRequest(t);
  const m = (id: MessageId) => messageHtml(id, {}, t);
  let active: { modal: ModalDialog; controller: AbortController } | undefined;

  function close() {
    active?.controller.abort();
    active?.modal.close();
  }

  function open(title: MessageId, trigger: HTMLElement, body: string) {
    close();
    const controller = new AbortController();
    const modal = new ModalDialog("workbench-dialog document-dialog memory-package-dialog");
    const { element: dialog } = modal;
    dialog.setAttribute("aria-labelledby", "memoryPackageTitle");
    active = { modal, controller };
    setMessageHtml(
      dialog,
      `<header>
        <h2 id="memoryPackageTitle" tabindex="-1">${m(title)}</h2>
        <button type="button" class="wb-button memory-package-close" data-memory-package-close
          ${messageAttributes("aria-label", "common.close", {}, t)} ${messageAttributes("data-tooltip", "common.close", {}, t)}>${codexIcon("x")}</button>
      </header>${body}`,
    );
    dialog.querySelector<HTMLButtonElement>("[data-memory-package-close]")!.onclick = close;
    modal.interceptCancel(close);
    dialog.addEventListener(
      "close",
      () => {
        controller.abort();
        dialog.remove();
        if (active?.modal === modal) {
          active = undefined;
          modal.restoreFocus();
        }
      },
      { once: true },
    );
    modal.show({ returnFocus: trigger });
    dialog.querySelector<HTMLElement>("h2")!.focus({ preventScroll: true });
    return { dialog, controller };
  }

  function showImport(project: string, trigger: HTMLElement, changed: () => void) {
    const { dialog, controller } = open("projects.memoryPackageImportTitle", trigger, memoryPackageImportHtml(t));
    attachMemoryPackageImport({ dialog, signal: controller.signal, api, project, t, changed });
  }

  function showExport(project: string, trigger: HTMLElement) {
    let keys: KeyBackup[] = [];
    try {
      keys = listEncryptionKeys();
    } catch {}
    const { dialog, controller } = open(
      "projects.memoryPackageExportTitle",
      trigger,
      `<section class="memory-package-body">
        <p>${m(keys.length ? "projects.memoryPackageExportHint" : "projects.memoryPackageMissingKey")}</p>
        ${
          keys.length > 1
            ? `<label class="wb-field"><span>${m("settings.encryptionKeys")}</span>
          <select>${keys.map((key) => `<option value="${key.fingerprint}" data-i18n-ignore>${escape(key.name)} · ${key.fingerprint.slice(0, 8)}</option>`).join("")}</select></label>`
            : ""
        }
        ${
          keys.length
            ? `<details class="memory-package-material-picker" data-package-material-picker>
          <summary>${m("projects.memoryMaterialTitle")} <span data-material-count role="status"></span></summary>
          <label class="wb-field"><span>${m("projects.memoryMaterialType")}</span><select data-material-type>
            <option value="files">${m("projects.memoryMaterialFiles")}</option>
            <option value="document">${m("projects.memoryMaterialDocuments")}</option>
          </select></label>
          <div class="memory-package-material-options" data-material-options></div>
          <button type="button" class="wb-button" data-material-more hidden>${m("projects.memoryMore")}</button>
        </details>`
            : ""
        }
        <p role="status" data-memory-package-status></p>
        <div class="memory-package-actions">
          ${keys.length ? `<button type="button" class="wb-button primary" data-memory-package-export>${codexIcon("download")}${m("projects.memoryPackageExport")}</button>` : `<a href="${keySettingsPath}" class="wb-button">${m("settings.encryptionKeys")}</a>`}
        </div>
      </section>`,
    );
    const button = dialog.querySelector<HTMLButtonElement>("[data-memory-package-export]");
    const status = dialog.querySelector<HTMLElement>("[data-memory-package-status]")!;
    const select = dialog.querySelector<HTMLSelectElement>("select:not([data-material-type])");
    if (!button) return;
    const picker = dialog.querySelector<HTMLDetailsElement>("[data-package-material-picker]")!;
    const path = "/api/projects/" + encodeURIComponent(project) + "/";
    const selected = memoryMaterialPicker(
      path + "memory-materials",
      picker,
      controller.signal,
      t,
      memoryCitationEditor(dialog, path, t, controller.signal),
    );
    button.onclick = async () => {
      const key = select ? keys.find((item) => item.fingerprint === select.value) : keys[0];
      if (!key) return;
      button.disabled = true;
      status.textContent = t("common.pageLoading");
      try {
        await downloadMemoryPackage(
          "/api/projects/" + encodeURIComponent(project) + "/memory-export",
          key,
          controller.signal,
          t,
          selected(),
        );
        status.textContent = t("projects.memoryPackageExported");
      } catch (error) {
        if (!controller.signal.aborted)
          status.textContent = error instanceof Error ? error.message : t("harness.errorUnavailable");
      } finally {
        if (!controller.signal.aborted) button.disabled = false;
      }
    };
  }

  function showReferences(project: string, trigger: HTMLButtonElement) {
    const { packageSource: packageId, memoryKey: key, memoryScope: scope } = trigger.dataset;
    if (!packageId || !key || !scope) return;
    const path = "/api/projects/" + encodeURIComponent(project) + "/";
    const { dialog, controller } = open(
      "projects.memoryMaterialReferences",
      trigger,
      `<section class="memory-package-body"><p role="status">${m("common.pageLoading")}</p><div data-reference-materials></div></section>`,
    );
    const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
    const results = dialog.querySelector<HTMLElement>("[data-reference-materials]")!;
    void api<MemoryArchiveImport>(
      path + "memory-import?" + new URLSearchParams({ package: packageId }),
      "GET",
      undefined,
      controller.signal,
    )
      .then((receipt) => {
        if (controller.signal.aborted) return;
        const files = receipt.materials ?? [];
        status.textContent = files.length ? "" : t("projects.memoryMaterialNoLocation");
        setMessageHtml(results, memoryMaterialList(t, files, { path, packageId, reference: { key, scope } }));
        bindMemoryMaterialList(
          results,
          () => files,
          memoryPackageReader(dialog, path, t, controller.signal),
          controller.signal,
        );
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          status.textContent = error instanceof Error ? error.message : t("harness.errorUnavailable");
      });
  }

  function showMaterial(project: string, hit: Omit<MemoryMaterialHit, "excerpt">, trigger: HTMLElement) {
    const { dialog, controller } = open(
      "projects.memoryMaterialTitle",
      trigger,
      '<section class="memory-package-body"></section>',
    );
    const path = "/api/projects/" + encodeURIComponent(project) + "/";
    memoryPackageReader(dialog, path, t, controller.signal, close)(
      trigger,
      hit.packageId,
      hit.material,
      hit.file,
      hit.location,
    );
  }

  return { showImport, showExport, showReferences, showMaterial, close };
}
