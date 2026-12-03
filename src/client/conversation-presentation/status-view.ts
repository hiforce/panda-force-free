import type { Translate } from "../../shared/i18n/messages.js";
import type { createSessionStatusProjection } from "./status-projection.js";
import { findElement } from "../core/dom.js";
import { codexIcon } from "../core/codex-icons.js";
import { localizeText, setMessageHtml, setOpaqueAttribute, setOpaqueText } from "../i18n/index.js";

type SessionProjection = ReturnType<typeof createSessionStatusProjection>;
type StatusView = ReturnType<SessionProjection["deriveSessionStatus"]>;

export function renderSessionStatus(
  root: HTMLElement,
  status: StatusView,
  { t, escapeHtml }: { t: Translate; escapeHtml(value: unknown): string },
) {
  if (!status) {
    root.hidden = true;
    root.replaceChildren();
    root.removeAttribute("data-state");
    return;
  }
  root.hidden = false;
  root.dataset.state = status.state;
  root.setAttribute(
    "aria-label",
    `${t("common.sessionStatus")}: ${status.label}${status.detail ? ` — ${status.detail}` : ""}`,
  );
  setOpaqueAttribute(root, "title", status.detail || status.label);
  setMessageHtml(
    root,
    `<span class="session-status-icon" aria-hidden="true">${codexIcon(status.icon)}</span><span class="session-status-copy">${escapeHtml(status.label)}</span>${status.detail ? `<span class="session-status-detail">${escapeHtml(status.detail)}</span>` : ""}`,
  );
}

export function renderThreadError(root: HTMLElement, error: { message: string } | null, t: Translate) {
  findElement("[data-thread-error]", root)?.remove();
  if (!error) return;
  const card = document.createElement("section");
  card.className = "thread-error-banner";
  card.dataset.threadError = "true";
  card.setAttribute("role", "alert");
  const heading = document.createElement("strong");
  localizeText(heading, "sessions.taskFailed", undefined, t);
  const message = document.createElement("p");
  setOpaqueText(message, error.message);
  card.append(heading, message);
  root.prepend(card);
}
