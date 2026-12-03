import {
  notificationKey,
  type NotificationCategory,
  type NotificationItem,
} from "../../shared/notifications/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { localizeText, setMessageHtml, setOpaqueText } from "../i18n/index.js";

export type NotificationMode = "preview" | "history" | "detail";

export interface NotificationContentState {
  mode: NotificationMode;
  entries: NotificationItem[];
  detail?: NotificationItem;
  direct(entry: NotificationItem): boolean;
}

type Icon = Parameters<typeof codexIcon>[0];
const kinds = {
  notice: ["notifications.notice", "bell"],
  document: ["creative.document", "file"],
  image: ["creative.image", "image"],
  slides: ["creative.slides", "monitor"],
  video: ["creative.video", "play"],
  web: ["creative.website", "globe"],
} satisfies Record<NotificationCategory, [MessageId, Icon]>;

function timestamp(entry: NotificationItem, full = false) {
  const time = document.createElement("time");
  time.dateTime = new Date(entry.createdAt).toISOString();
  time.textContent = new Intl.DateTimeFormat(
    document.documentElement.lang || "en",
    full
      ? { dateStyle: "long", timeStyle: "short" }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  ).format(entry.createdAt);
  return time;
}

export class NotificationContentView {
  readonly list = document.createElement("ol");
  readonly detail = document.createElement("section");
  private readonly detailTitle = document.createElement("h3");
  private readonly detailMeta = document.createElement("div");
  private readonly description = document.createElement("p");
  private entries: NotificationItem[] = [];
  private signature = "";

  constructor(
    private readonly t: Translate,
    onEntry: (entry: NotificationItem) => void,
  ) {
    this.list.className = "notification-center-list";
    this.list.setAttribute("role", "list");
    this.detail.className = "notification-detail";
    this.detailMeta.className = "notification-detail-meta";
    this.description.className = "notification-description";
    this.detail.append(this.detailTitle, this.detailMeta, this.description);
    this.list.onclick = (event) => {
      const row = (event.target as Element).closest<HTMLButtonElement>("[data-notification-key]");
      const item = this.entries.find((entry) => row?.dataset.notificationKey === notificationKey(entry));
      if (item) onEntry(item);
    };
  }

  findRow(key: string) {
    return this.list.querySelector<HTMLButtonElement>(`[data-notification-key="${CSS.escape(key)}"]`);
  }

  render(state: NotificationContentState) {
    this.detail.hidden = state.mode !== "detail";
    this.list.hidden = state.mode === "detail" || !state.entries.length;
    this.entries = state.entries;
    if (state.detail) this.renderDetail(state.detail);
    const signature = JSON.stringify([state.entries, document.documentElement.lang, state.mode]);
    if (signature === this.signature) return;
    this.signature = signature;
    const active = document.activeElement;
    const focus =
      active instanceof HTMLElement && this.list.contains(active) ? active.dataset.notificationKey : undefined;
    const scroll = this.list.scrollTop;
    this.list.replaceChildren(
      ...state.entries.map((entry) => this.row(entry, state.mode === "preview" && state.direct(entry))),
    );
    this.list.scrollTop = scroll;
    return focus && !this.list.hidden ? focus : undefined;
  }

  private renderDetail(entry: NotificationItem) {
    const [label, icon] = kinds[entry.category ?? "notice"] ?? kinds.notice;
    const type = document.createElement("span");
    const stamp = timestamp(entry, true);
    this.detailTitle.textContent = entry.title || this.t("notifications.ready");
    localizeText(type, label, undefined, this.t);
    const picture = document.createElement("span");
    picture.className = "notification-row-icon";
    setMessageHtml(picture, codexIcon(icon));
    this.detailMeta.replaceChildren(picture, type, stamp);
    this.description.hidden = !entry.description;
    setOpaqueText(this.description, entry.description ?? "");
  }

  private row(entry: NotificationItem, direct: boolean) {
    const row = document.createElement("li");
    const action = document.createElement("button");
    action.type = "button";
    const [label, icon] = kinds[entry.category ?? "notice"] ?? kinds.notice;
    action.className = "notification-row";
    action.dataset.notificationKey = notificationKey(entry);
    action.dataset.unread = String(entry.readAt === null);
    const picture = document.createElement("span");
    picture.className = "notification-row-icon";
    setMessageHtml(picture, codexIcon(icon));
    const text = document.createElement("span");
    text.className = "notification-row-copy";
    const title = document.createElement("strong");
    title.textContent = entry.title || this.t("notifications.ready");
    title.title = title.textContent;
    const type = document.createElement("span");
    localizeText(type, label, undefined, this.t);
    text.append(title, type);
    const side = document.createElement("span");
    side.className = "notification-row-aside";
    const mark = document.createElement("span");
    mark.className = "notification-row-dot";
    if (entry.readAt === null) {
      const unread = document.createElement("span");
      unread.className = "sr-only";
      localizeText(unread, "notifications.new", undefined, this.t);
      mark.append(unread);
    }
    const arrow = document.createElement("span");
    setMessageHtml(arrow, codexIcon(direct ? "arrowUpRight" : "chevronRight"));
    side.append(mark, timestamp(entry), arrow);
    action.append(picture, text, side);
    row.append(action);
    return row;
  }
}
