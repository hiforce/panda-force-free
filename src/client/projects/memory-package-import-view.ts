import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { memoryPackageExtension, type MemoryArchivePreview } from "../../shared/project-memory/archive.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { keySettingsPath } from "../encryption-keys/key-store.js";
import { messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { memoryMaterialList } from "./memory-package-materials.js";

const actions = {
  added: "projects.memoryPackageAdded",
  duplicate: "projects.memoryPackageDuplicate",
  conflict: "projects.memoryPackageConflict",
} as const;

export function memoryPackageImportHtml(t: Translate) {
  const m = (id: MessageId) => messageHtml(id, {}, t);
  return `<section class="memory-package-body">
      <section class="memory-package-queue" data-memory-queue hidden>
        <h3>${m("projects.memoryPackageQueue")}</h3>
        <ul data-memory-queue-list></ul>
        <p role="status"></p>
      </section>
      <form class="wb-form">
        <input type="file" accept="${memoryPackageExtension}" hidden data-memory-package-file>
        <button type="button" class="memory-package-drop" data-memory-package-choose
          ${messageAttributes("aria-label", "projects.memoryPackageChoose", {}, t)} aria-describedby="memoryPackageHint">
          <span class="memory-package-file-icon">${codexIcon("arrowUp")}</span>
          <span class="memory-package-file-copy">
            <strong data-memory-package-name>${m("projects.memoryPackageChoose")}</strong>
            <small id="memoryPackageHint">${m("projects.memoryPackageDropHint")}</small>
          </span>
        </button>
        <div class="memory-package-transfer" data-memory-package-transfer hidden>
          <div><label for="memoryPackageProgress">${m("projects.memoryPackageUploading")}</label>
            <span data-memory-package-percent></span></div>
          <progress id="memoryPackageProgress" max="100" value="0"></progress>
        </div>
        <label class="wb-field" data-memory-package-unlock hidden><span>${m("settings.encryptionKeyPassphrase")}</span>
          <input type="password" autocomplete="off" maxlength="1024"></label>
        <a href="${keySettingsPath}" class="wb-button memory-package-settings-link" data-memory-package-settings hidden>${m("settings.encryptionKeys")}</a>
        <p role="status" data-memory-package-status></p>
        <div data-memory-package-preview></div>
        <div class="memory-package-actions" hidden>
          <button type="button" class="wb-button" data-memory-package-stop hidden>${m("projects.memoryPackagePause")}</button>
          <button type="button" class="wb-button primary" data-memory-package-review hidden disabled>${m("projects.memoryPackagePreview")}</button>
          <button type="submit" class="wb-button primary" hidden disabled>${m("projects.memoryPackageImport")}</button>
        </div>
      </form>
      <details><summary>${m("projects.memoryPackageImports")}</summary><div data-memory-package-history></div></details>
      </section>`;
}

export function memoryImportSummary(
  t: Translate,
  { added, duplicate, conflict, invalid }: Pick<MemoryArchivePreview, "added" | "duplicate" | "conflict" | "invalid">,
) {
  return t("projects.memoryPackageSummary", { added, duplicate, conflict, invalid });
}

type ImportControls = {
  busy: boolean;
  cloud: boolean;
  fileSelected: boolean;
  addressed: boolean;
  hasRecipient: boolean;
  remote: boolean;
  transferring: boolean;
  preview?: MemoryArchivePreview;
};

type ImportActions = {
  selectFile(candidate: File | undefined): void;
  busy(): boolean;
  update(): void;
  pause(): void;
  review(): void;
  submit(): void;
};

export function attachMemoryImportView(dialog: HTMLDialogElement, t: Translate) {
  const get = <T extends Element>(selector: string) => dialog.querySelector<T>(selector)!;
  const form = get<HTMLFormElement>("form");
  const file = get<HTMLInputElement>("[data-memory-package-file]");
  const picker = get<HTMLButtonElement>("[data-memory-package-choose]");
  const fileName = get<HTMLElement>("[data-memory-package-name]");
  const fileHint = get<HTMLElement>("#memoryPackageHint");
  const transferRow = get<HTMLElement>("[data-memory-package-transfer]");
  const progress = get<HTMLProgressElement>("progress");
  const percentText = get<HTMLElement>("[data-memory-package-percent]");
  const stop = get<HTMLButtonElement>("[data-memory-package-stop]");
  const unlock = get<HTMLLabelElement>("[data-memory-package-unlock]");
  const password = get<HTMLInputElement>("[type=password]");
  const keyLink = get<HTMLAnchorElement>("[data-memory-package-settings]");
  const actionRow = get<HTMLElement>(".memory-package-actions");
  const review = get<HTMLButtonElement>("[data-memory-package-review]");
  const submit = get<HTMLButtonElement>('[type="submit"]');
  const status = get<HTMLElement>("[data-memory-package-status]");
  const queue = get<HTMLElement>("[data-memory-queue]");
  const previewShell = get<HTMLElement>("[data-memory-package-preview]");

  return {
    queue,
    passphrase: () => password.value,
    status(text: string) {
      status.textContent = text;
    },
    controls({ busy, cloud, fileSelected, addressed, hasRecipient, remote, transferring, preview }: ImportControls) {
      file.disabled = picker.disabled = busy;
      queue.toggleAttribute("data-reviewing", Boolean(preview && remote));
      unlock.hidden = cloud || !hasRecipient || Boolean(preview) || transferring;
      password.disabled = busy || unlock.hidden;
      keyLink.hidden = cloud || !addressed || hasRecipient;
      review.hidden = cloud ? !fileSelected || transferring : unlock.hidden;
      review.disabled = busy || review.hidden || (!cloud && !password.value);
      review.textContent = t(cloud ? "projects.memoryPackageUploadAction" : "projects.memoryPackagePreview");
      stop.hidden = !transferring;
      submit.hidden =
        !preview ||
        preview.imported ||
        preview.withdrawn ||
        !(preview.added + preview.conflict + (preview.materials?.length ?? 0));
      submit.disabled = busy || submit.hidden;
      actionRow.hidden = review.hidden && stop.hidden && submit.hidden;
    },
    selectFile(name: string, bytes: number) {
      picker.dataset.selected = "";
      fileName.textContent = name;
      fileName.title = name;
      const size = new Intl.NumberFormat(document.documentElement.lang, { maximumFractionDigits: 1 });
      const mib = bytes >= 1024 * 1024;
      fileHint.textContent = t(mib ? "projects.memoryPackageSizeMb" : "projects.memoryPackageSizeKb", {
        size: size.format(bytes / (mib ? 1024 * 1024 : 1024)),
      });
    },
    resetFile() {
      password.value = "";
      delete picker.dataset.selected;
      previewShell.replaceChildren();
      transferRow.hidden = true;
      fileName.textContent = t("projects.memoryPackageChoose");
      fileName.removeAttribute("title");
      fileHint.textContent = t("projects.memoryPackageDropHint");
    },
    clearPassword() {
      password.value = "";
    },
    clearPreview() {
      previewShell.replaceChildren();
    },
    focusSelection() {
      (unlock.hidden ? picker : password).focus({ preventScroll: true });
    },
    uploadProgress(size: number) {
      transferRow.hidden = false;
      const format = new Intl.NumberFormat(document.documentElement.lang, { style: "percent" });
      const update = (bytes: number) => {
        const fraction = Math.floor((bytes * 100) / size);
        progress.value = fraction;
        percentText.textContent = format.format(fraction / 100);
      };
      update(0);
      return update;
    },
    finishUpload() {
      transferRow.hidden = true;
    },
    preview(result: MemoryArchivePreview) {
      password.value = "";
      status.textContent = result.withdrawn
        ? t("projects.memoryPackageWithdrawn")
        : result.imported
          ? t("projects.memoryPackageAlreadyImported")
          : result.materials?.length && !result.records.length && !result.invalid
            ? ""
            : memoryImportSummary(t, result);
      setMessageHtml(
        previewShell,
        `<ul class="memory-package-preview-list">${result.records
          .map(
            (record) =>
              `<li><div><strong data-i18n-ignore>${escape(record.key)}</strong> <code data-i18n-ignore>${escape(record.scope)}</code>
        <span>${messageHtml(actions[record.action], {}, t)}</span></div>
        <ul>${record.values.map((value) => `<li data-i18n-ignore>${escape(value)}</li>`).join("")}</ul></li>`,
          )
          .join("")}</ul>${memoryMaterialList(t, result.materials ?? [])}`,
      );
    },
    bind(callbacks: ImportActions) {
      password.oninput = callbacks.update;
      picker.onclick = () => file.click();
      file.onchange = () => {
        callbacks.selectFile(file.files?.[0]);
        file.value = "";
      };
      picker.ondragover = (event) => {
        event.preventDefault();
        if (!callbacks.busy() && event.dataTransfer) {
          event.dataTransfer.dropEffect = "copy";
          picker.dataset.dragging = "";
        }
      };
      picker.ondragleave = () => delete picker.dataset.dragging;
      picker.ondrop = (event) => {
        event.preventDefault();
        delete picker.dataset.dragging;
        callbacks.selectFile(event.dataTransfer?.files[0]);
      };
      stop.onclick = callbacks.pause;
      review.onclick = callbacks.review;
      form.onsubmit = (event) => {
        event.preventDefault();
        if (!submit.disabled) callbacks.submit();
      };
    },
  };
}
