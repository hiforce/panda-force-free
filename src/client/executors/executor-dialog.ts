import { executorCredentialTarget, executorKinds } from "../../shared/creation/media-executors.js";
import type {
  CreationMediaExecutor,
  CreationMediaKind,
  ExecutorCategory,
} from "../../shared/creation/media-executors.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { localizeText, setMessageHtml } from "../i18n/index.js";
import { executorCategory, executorEndpoint } from "./executor-catalog.js";
import type { ExecutorCatalog } from "./executor-catalog.js";
import { createExecutorCredentialDialog } from "./executor-credential-dialog.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { createExecutorFormFields } from "./executor-form-fields.js";
import { executorFormHtml } from "./executor-form-view.js";
import { createMediaCliSettings } from "./media-cli.js";

interface EditorOptions {
  catalog: ExecutorCatalog;
  category?: ExecutorCategory;
  kind?: CreationMediaKind;
  existing?: CreationMediaExecutor;
  saved(executor: CreationMediaExecutor, signal: AbortSignal): Promise<void>;
  focusFallback?(): HTMLElement | undefined;
}

export function createExecutorDialog(t: Translate, reload: () => Promise<ExecutorCatalog | undefined>) {
  const api = runtimeRequest(t);
  const modal = new ModalDialog("session-dialog executor-dialog", { host: document.createDocumentFragment() });
  const dialog = modal.element;
  dialog.setAttribute("aria-labelledby", "executor-dialog-title");
  let focusFallback: EditorOptions["focusFallback"];
  let controller: AbortController | undefined;
  let busy = false;
  let updateCatalog: ((value: ExecutorCatalog) => void) | undefined;

  const credentialEditor = createExecutorCredentialDialog(t);
  const cli = createMediaCliSettings(t, async (registration) => {
    const signal = controller?.signal;
    if (!signal || signal.aborted || registration.aborted) return;
    const current = await reload();
    if (current && !signal.aborted && !registration.aborted && dialog.open) updateCatalog?.(current);
  });
  modal.interceptCancel(() => {
    if (!busy) close();
  });
  dialog.addEventListener("close", () => {
    if (!dialog.open) release();
  });

  function release() {
    if (!controller) return;
    const active = controller;
    controller = undefined;
    active.abort();
    credentialEditor.close();
    cli.hide();
    dialog.querySelector("form")?.reset();
    dialog.remove();
    dialog.replaceChildren();
    modal.restoreFocus({ fallback: () => focusFallback?.() ?? null, preventScroll: false });
    focusFallback = undefined;
    updateCatalog = undefined;
    busy = false;
  }

  function close() {
    modal.close();
    release();
  }

  function open(opener: HTMLElement, options: EditorOptions) {
    if (controller || !opener.isConnected || options.catalog.configured === false) return;
    const catalog = options.catalog;
    const { existing, kind } = options;
    const original = catalog.presets.find((item) => item.id === existing?.preset);
    if (existing && !original) return;
    const category = existing ? executorCategory(existing.kind, original) : (kind ?? options.category ?? "image");
    const categories: readonly ExecutorCategory[] = kind ? [kind, "cli"] : [...executorKinds, "cli"];
    const id = existing?.id ?? crypto.randomUUID();
    focusFallback = options.focusFallback;
    controller = new AbortController();
    const signal = controller.signal;
    setMessageHtml(dialog, executorFormHtml(t, categories, !!existing));
    const form = dialog.querySelector<HTMLFormElement>("form")!;
    const fields = createExecutorFormFields({
      form,
      t,
      catalog,
      category,
      kind,
      existing,
      signal,
      isBusy: () => busy,
      credentialEditor,
    });
    const { addCredential, credential, displayName, model, status } = fields;
    const registry = form.querySelector<HTMLElement>("[data-executor-cli]")!;
    const dismiss = form.querySelector<HTMLButtonElement>("[data-media-dismiss]")!;
    const controls = [...form.querySelectorAll<HTMLInputElement>('input[name="category"]')];

    function showCategory(next: ExecutorCategory) {
      fields.chooseCategory(next);
      if (next === "cli" && !existing) cli.show(registry);
      else {
        cli.hide();
        registry.hidden = true;
      }
      fields.showProviders();
    }

    for (const [index, control] of controls.entries()) {
      const option = categories[index]!;
      control.checked = option === category;
      control.onchange = () => {
        if (control.checked) showCategory(option);
      };
    }
    if (existing && original) {
      displayName.value = existing.name;
      fields.showProviders(executorCredentialTarget(original), existing.model ?? original.models[0]?.id);
      fields.showCredentials(existing.credentialId ?? "legacy");
    } else showCategory(category);
    updateCatalog = fields.updateCatalog;
    dismiss.onclick = close;
    form.onsubmit = (event) => {
      event.preventDefault();
      const preset = fields.selectedPreset();
      if (!preset || !credential.value || busy) return;
      busy = true;
      dismiss.disabled = true;
      for (const control of controls) control.disabled = true;
      fields.disable();
      status.hidden = false;
      status.dataset.tone = "pending";
      localizeText(status, "creation.mediaChecking", {}, t);
      void api<CreationMediaExecutor>(
        executorEndpoint,
        "POST",
        {
          preset: preset.id,
          model: model.value,
          name: displayName.value,
          ...(credential.value !== "legacy" ? { credentialId: credential.value } : {}),
          id,
          revision: existing?.revision ?? 0,
        },
        AbortSignal.any([signal, AbortSignal.timeout(30000)]),
      )
        .then(async (saved) => {
          if (signal.aborted) return;
          await options.saved(saved, signal);
          if (!signal.aborted) close();
        })
        .catch((error: { code?: string }) => {
          if (signal.aborted) return;
          const messages: Record<string, MessageId> = {
            authentication: "creation.mediaAuthentication",
            rateLimited: "creation.mediaRateLimited",
            conflict: "creation.executorConnectionChanged",
            unavailable: "creation.executorSaveRetry",
            notFound: "creation.credentialUnavailable",
          };
          status.dataset.tone = "error";
          localizeText(status, messages[error.code ?? ""] ?? "creation.mediaInvalidConnection", {}, t);
        })
        .finally(() => {
          if (signal.aborted) return;
          busy = false;
          dismiss.disabled = false;
          for (const control of controls) control.disabled = false;
          fields.restore();
        });
    };
    document.body.append(dialog);
    modal.show({ returnFocus: opener });
    (existing
      ? credential.disabled
        ? addCredential
        : credential
      : controls.find((control) => control.checked)
    )?.focus();
  }

  return { open, close };
}
