import { test, expect } from "bun:test";
import { JSDOM } from "jsdom";
import { ActivityRows } from "../../src/client/creation/activity-rows.js";

test("creation updates keep untouched row controls, focus, order and empty state", () => {
  const dom = new JSDOM("<main></main>");
  try {
    const document = dom.window.document;
    const list = document.querySelector("main")!;
    const rows = new ActivityRows();
    let builds = 0;
    const row = (key: string, state: string) => ({
      key,
      fields: [state],
      html: () => {
        builds++;
        return `<a href="/" data-activity-task="1">${state}</a><button data-history-clear="1">Remove</button>`;
      },
    });
    const a = row("personal:1", "open"),
      b = row("application:1", "queued");
    rows.update(list, [a, b], "none");
    const control = list.querySelector("button")!;
    control.focus();
    rows.update(list, [a, b], "none");
    expect(builds).toBe(2);
    rows.update(list, [row(b.key, "done"), a], "none");
    expect(builds).toBe(3);
    expect(list.lastElementChild!.querySelector("button")).toBe(control);
    expect(document.activeElement).toBe(control);
    rows.update(list, [row(a.key, "saved")], "none");
    expect(document.activeElement).toBe(list.querySelector("button"));
    expect(list.children).toHaveLength(1);
    rows.update(list, [], "empty");
    expect(list.textContent).toBe("empty");
  } finally {
    dom.window.close();
  }
});
