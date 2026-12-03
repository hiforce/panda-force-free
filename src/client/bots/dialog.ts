import { setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { botUi, type BotContext } from "./ui.js";
import type { MessageId } from "../../shared/i18n/messages.js";
const pendingFocus = new WeakMap<HTMLDialogElement, HTMLElement>();
const replacedDialogs = new WeakSet<HTMLDialogElement>();

/** Native dialogs own focus trapping; closing removes all draft or secret DOM. */
export function botDialog(
  host: HTMLElement,
  context: BotContext,
  title: MessageId,
  hint: MessageId | null,
  body: string,
  restoreFocus?: HTMLElement,
) {
  const { h, button } = botUi(context.t),
    previous = restoreFocus ?? document.activeElement,
    modal = new ModalDialog("bot-dialog wb-form", { host });
  const { element: dialog } = modal;
  dialog.setAttribute("aria-labelledby", "botDialogTitle");
  setMessageHtml(
    dialog,
    `<header class="bot-dialog-heading"><div><h2 id="botDialogTitle">${h(title)}</h2>${hint ? `<p>${h(hint)}</p>` : ""}</div>${button("common.close", "data-close", false, "x")}<div class="bot-dialog-notice" role="status" aria-live="polite" data-bot-dialog-notice></div></header><div class="bot-dialog-body">${body}</div>`,
  );
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape") event.stopPropagation();
  });
  dialog.querySelector<HTMLButtonElement>("[data-close]")!.onclick = () => dialog.close();
  dialog.oncancel = (event) => {
    if (dialog.dataset.pending === "true") event.preventDefault();
  };
  dialog.addEventListener("close", () => {
    dialog.remove();
    if (replacedDialogs.has(dialog)) return;
    queueMicrotask(() =>
      modal.restoreFocus({
        fallback: () => {
          const marker =
            previous instanceof HTMLElement
              ? Object.entries(previous.dataset).find(([key]) =>
                  ["edit", "newBot", "issueKey", "detail", "integrationFocus"].includes(key),
                )
              : null;
          const target = marker
            ? host.querySelector<HTMLElement>(
                `[data-${marker[0].replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}="${CSS.escape(marker[1] ?? "")}"]`,
              )
            : null;
          const fallback = target ?? host.querySelector<HTMLElement>("h1");
          if (fallback && !target) fallback.tabIndex = -1;
          return fallback;
        },
      }),
    );
  });
  modal.show({ returnFocus: previous });
  return dialog;
}
export function dialogPending(dialog: HTMLDialogElement, pending: boolean) {
  if (pending && dialog.contains(document.activeElement)) {
    pendingFocus.set(dialog, document.activeElement as HTMLElement);
    dialog.tabIndex = -1;
    dialog.focus({ preventScroll: true });
  }
  dialog.dataset.pending = String(pending);
  dialog.setAttribute("aria-busy", String(pending));
  dialog
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement>(
      "input, textarea, select, button",
    )
    .forEach((button) => {
      if (pending) button.dataset.wasDisabled = String(button.disabled);
      button.disabled = pending || button.dataset.wasDisabled === "true";
    });
  if (!pending && dialog.open && document.activeElement === dialog) {
    const previous = pendingFocus.get(dialog);
    const next = previous?.isConnected ? previous : dialog.querySelector<HTMLInputElement>("[data-key]");
    next?.focus({ preventScroll: true });
    pendingFocus.delete(dialog);
  }
}

export function closeReplacedBotDialog(dialog: HTMLDialogElement) {
  replacedDialogs.add(dialog);
  dialog.close();
  dialog.remove();
}

export function isBotDialogOpen(dialog: HTMLDialogElement) {
  return dialog.open && dialog.isConnected;
}

export function setBotDialogNotice(dialog: HTMLDialogElement, message: string) {
  const notice = dialog.querySelector<HTMLElement>("[data-bot-dialog-notice]")!;
  notice.textContent = message;
  notice.hidden = !message;
}

export function runBotDialogAction(
  dialog: HTMLDialogElement,
  context: BotContext,
  work: () => Promise<void>,
  after?: () => void,
) {
  if (!isBotDialogOpen(dialog) || dialog.dataset.pending === "true") return;
  return context.execute(async () => {
    if (!isBotDialogOpen(dialog) || dialog.dataset.pending === "true") return;
    dialogPending(dialog, true);
    try {
      await work();
    } catch (error) {
      if (isBotDialogOpen(dialog)) throw error;
    } finally {
      if (isBotDialogOpen(dialog)) {
        dialogPending(dialog, false);
        after?.();
      }
    }
  });
}

export async function finishBotDialogAction(dialog: HTMLDialogElement, context: BotContext, message: MessageId) {
  if (!isBotDialogOpen(dialog)) return;
  let notice = context.t(message);
  try {
    await context.reload();
  } catch {
    // Refreshing the list cannot undo a mutation already acknowledged by the server.
    notice += " " + context.t("cli.botLoadFailed");
  }
  if (!isBotDialogOpen(dialog)) return;
  dialog.close();
  context.notice(notice);
}
