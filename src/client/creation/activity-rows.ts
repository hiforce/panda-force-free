import { setMessageHtml } from "../i18n/index.js";
interface Row {
  key: string;
  fields: readonly unknown[];
  html(): string;
}
type Saved = { node: HTMLElement; fields: readonly unknown[] };

/** Keep stable controls and scroll anchors when another creation changes. */
export class ActivityRows {
  private saved = new Map<string, Saved>();
  clear() {
    this.saved.clear();
  }
  update(list: HTMLElement, rows: Row[], empty: string) {
    if (!rows.length) {
      this.clear();
      if (list.firstElementChild?.classList.contains("creation-activity-empty") && list.textContent === empty) return;
      const message = list.ownerDocument.createElement("p");
      message.className = "creation-activity-empty";
      message.textContent = empty;
      list.replaceChildren(message);
      return;
    }
    const next = new Map<string, Saved>();
    const focused = list.ownerDocument.activeElement;
    const current =
      focused instanceof list.ownerDocument.defaultView!.HTMLElement && list.contains(focused) ? focused : null;
    let restore: HTMLElement | null = null;
    for (const [index, row] of rows.entries()) {
      const old = this.saved.get(row.key);
      const node = old?.node ?? list.ownerDocument.createElement("div");
      if (!old) node.className = "creation-record-shell";
      if (!old || old.fields.length !== row.fields.length || row.fields.some((value, i) => value !== old.fields[i])) {
        const control =
          current && node.contains(current)
            ? current.closest("[data-history-clear]")
              ? "[data-history-clear]"
              : "[data-activity-task]"
            : null;
        setMessageHtml(node, row.html());
        if (control) restore = node.querySelector(control);
      }
      if (list.children.item(index) !== node) list.insertBefore(node, list.children.item(index));
      next.set(row.key, { node, fields: row.fields });
    }
    while (list.children.length > rows.length) list.lastElementChild!.remove();
    this.saved = next;
    const target = restore ?? current;
    if (target?.isConnected && list.ownerDocument.activeElement !== target) target.focus({ preventScroll: true });
  }
}
