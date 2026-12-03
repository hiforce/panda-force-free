import type { HarnessPermission } from "../../shared/harness/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { setMessageHtml } from "../i18n/index.js";
import type { HarnessSnapshot } from "./api.js";

/** Protocol option identifiers stay unchanged; the application owns the action labels and layout. */
export function harnessPermissionCard(permission: HarnessPermission, t: Translate, pending: boolean) {
  const headingId = `harness-permission-${permission.id}`;
  return `<section class="approval-card harness-permission" data-harness-permission-card="${escapeHtml(permission.id)}" aria-labelledby="${escapeHtml(headingId)}" aria-busy="${pending}">
    <header class="harness-permission-heading">${codexIcon("shield")}<strong id="${escapeHtml(headingId)}">${escapeHtml(t("harness.permissions"))}</strong><span role="status" data-permission-status ${pending ? "" : "hidden"}>${escapeHtml(t("harness.responding"))}</span></header>
    <p class="harness-permission-preview">${escapeHtml(permission.title)}</p>
    <div class="approval-actions harness-permission-actions"><div class="approval-actions-main">${permission.options
      .filter((option) => option.kind === "allow_once" || option.kind === "reject_once")
      .map(
        (option) =>
          `<button type="button" class="${option.kind === "allow_once" ? "approval-primary" : "approval-deny danger"}" data-harness-permission="${escapeHtml(permission.id)}" data-harness-option="${escapeHtml(option.id)}" title="${escapeHtml(option.name)}" ${pending ? "disabled" : ""}>${escapeHtml(t(option.kind === "allow_once" ? "common.allowOnce" : "common.deny"))}</button>`,
      )
      .join(
        "",
      )}<button type="button" class="approval-leading" data-harness-permission="${escapeHtml(permission.id)}" ${pending ? "disabled" : ""}>${escapeHtml(t("harness.cancel"))}</button></div></div>
    <details class="harness-permission-details" data-permission-details="${escapeHtml(permission.id)}"><summary>${escapeHtml(t("harness.permissionDetails"))}${codexIcon("chevronDown")}</summary><pre tabindex="0"><code>${escapeHtml(permission.title)}</code></pre></details>
  </section>`;
}

interface HarnessInteractionState {
  conversation: Pick<HarnessSnapshot["conversation"], "id" | "activeRunId">;
  run: Pick<NonNullable<HarnessSnapshot["run"]>, "id" | "status"> | null;
  permissions: readonly HarnessPermission[];
}

interface HarnessInteractionActions {
  recover(conversationId: string): Promise<unknown>;
  respond(conversationId: string, requestId: string, optionId: string | null): Promise<unknown>;
  report(error: unknown): void;
}

/** Owns the approval cards and pending submissions for the currently displayed conversation. */
export class HarnessInteractionView {
  private host: HTMLElement | null = null;
  private conversationId: string | null = null;
  private readonly submissions = new Set<string>();
  private disposed = false;

  constructor(
    private readonly t: Translate,
    private readonly actions: HarnessInteractionActions,
  ) {}

  activate(id: string | null) {
    if (this.conversationId === id) return;
    this.conversationId = id;
    this.host?.replaceChildren();
    this.refreshLabels();
  }
  refreshLabels() {
    this.host?.removeAttribute("data-signature");
  }
  dispose() {
    this.disposed = true;
    this.host?.remove();
    this.host = null;
    this.conversationId = null;
    this.submissions.clear();
  }

  private mount() {
    if (!this.host) {
      this.host = document.createElement("div");
      this.host.id = "harnessInteractions";
      this.host.className = "harness-interactions";
    }
    if (!this.host.isConnected) document.querySelector("#composer")!.before(this.host);
    return this.host;
  }

  render(snapshot: HarnessInteractionState) {
    if (this.disposed) return;
    const id = snapshot.conversation.id;
    this.activate(id);
    const host = this.mount();
    const uncertain = snapshot.run?.status === "uncertain" && snapshot.conversation.activeRunId === snapshot.run.id;
    const signature = JSON.stringify([id, snapshot.permissions, uncertain]);
    const prefix = `${id}:`;
    const present = new Set(snapshot.permissions.map((permission) => prefix + permission.id));
    for (const key of this.submissions) if (key.startsWith(prefix) && !present.has(key)) this.submissions.delete(key);
    if (host.dataset.signature === signature) return;
    const detailsState = new Map(
      [...host.querySelectorAll<HTMLDetailsElement>("[data-permission-details]")].map((details) => [
        details.dataset.permissionDetails,
        { open: details.open, scroll: details.querySelector("pre")?.scrollTop ?? 0 },
      ]),
    );
    const t = this.t;
    host.dataset.signature = signature;
    setMessageHtml(
      host,
      `${uncertain ? `<p role="status">${escapeHtml(t("harness.uncertain"))}</p><button class="wb-button" type="button" data-harness-recover>${escapeHtml(t("harness.recover"))}</button>` : ""}${snapshot.permissions
        .map((permission) => harnessPermissionCard(permission, t, this.submissions.has(prefix + permission.id)))
        .join("")}`,
    );
    for (const details of host.querySelectorAll<HTMLDetailsElement>("[data-permission-details]")) {
      const saved = detailsState.get(details.dataset.permissionDetails);
      if (!saved) continue;
      details.open = saved.open;
      const content = details.querySelector("pre");
      if (content) content.scrollTop = saved.scroll;
    }
    host.querySelector<HTMLButtonElement>("[data-harness-recover]")?.addEventListener("click", () => {
      void this.actions.recover(id).catch((error) => this.report(error));
    });
    for (const button of host.querySelectorAll<HTMLButtonElement>("[data-harness-permission]"))
      button.onclick = () => this.respond(id, button);
  }

  private report(error: unknown) {
    if (!this.disposed) this.actions.report(error);
  }

  private respond(id: string, button: HTMLButtonElement) {
    if (id !== this.conversationId) return;
    const requestId = button.dataset.harnessPermission!;
    const key = `${id}:${requestId}`;
    if (this.submissions.has(key)) return;
    this.submissions.add(key);
    const card = button.closest<HTMLElement>("[data-harness-permission-card]")!;
    this.markPending(card, true);
    void this.actions.respond(id, requestId, button.dataset.harnessOption ?? null).catch((error) => {
      this.submissions.delete(key);
      const host = this.host;
      if (id === this.conversationId && host) {
        this.refreshLabels();
        const visibleCard = [...host.querySelectorAll<HTMLElement>("[data-harness-permission-card]")].find(
          (value) => value.dataset.harnessPermissionCard === requestId,
        );
        if (visibleCard) this.markPending(visibleCard, false);
      }
      this.report(error);
    });
  }

  private markPending(card: HTMLElement, pending: boolean) {
    card.setAttribute("aria-busy", String(pending));
    const status = card.querySelector<HTMLElement>("[data-permission-status]");
    if (status) status.hidden = !pending;
    for (const control of card.querySelectorAll<HTMLButtonElement>("[data-harness-permission]"))
      control.disabled = pending;
  }
}
