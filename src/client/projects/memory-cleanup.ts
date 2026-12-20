import { codexIcon } from "../core/codex-icons.js";
import type { MemoryEntry, MemoryCleanupView, MemoryCleanupItem } from "../../shared/project-memory/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import type { runtimeRequest } from "../runtime-access/request.js";

const button = (action: string, text: string, id = "", disabled = false) =>
  `<button type="button" class="wb-button ${action === "apply" ? "primary" : ""}" data-clean="${action}" data-id="${escape(id)}" ${disabled ? "disabled" : ""}>${text}</button>`;

function cleanupItems(t: Translate, dates: Intl.DateTimeFormat, sources: (e: MemoryEntry) => string) {
  const label = {
    merge: "projects.cleanupMerge",
    archive: "projects.cleanupArchive",
    replace: "projects.cleanupReplace",
    conflict: "projects.cleanupConflict",
  } as const;
  function item(c: MemoryCleanupItem, index: number, history = false) {
    const name = escape(c.before[0]?.title || c.before[0]?.key || c.reason);
    const choose =
      history || c.kind === "conflict"
        ? ""
        : `<label class="mc-select"><input type="checkbox" aria-label="${name}" data-choice="${index}"></label>`;
    return `<article class="mc-item">${choose}<details>
      <summary><span class="mc-kind" data-kind="${c.kind}">${messageHtml(label[c.kind], {}, t)}</span><strong data-i18n-ignore>${name}</strong>${codexIcon("chevronRight")}</summary>
      <div class="mc-detail"><p data-i18n-ignore>${escape(c.reason)}</p>
      ${c.value ? `<div class="mc-result"><strong>${messageHtml("projects.cleanupAfter", {}, t)}</strong><p data-i18n-ignore>${escape(c.value)}</p></div>` : ""}
      ${c.before
        .map(
          (
            e,
          ) => `<div class="mc-fact"><label>${!history && c.kind === "conflict" ? `<input type="radio" name="choice-${index}" data-choice="${index}" value="${escape(e.id)}">` : ""}<span data-i18n-ignore><strong>${escape(e.title || e.key)}</strong> <time>${e.recordedAt ? escape(dates.format(e.recordedAt)) : ""}</time><br>${escape(e.value ?? "")}</span></label>
      <details><summary>${messageHtml("projects.memorySources", {}, t)}</summary>${sources(e)}</details></div>`,
        )
        .join("")}</div></details></article>`;
  }
  return { item };
}
function cleanupRenderer(body: HTMLElement, t: Translate, sources: (e: MemoryEntry) => string) {
  const dates = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: "medium", timeStyle: "short" });
  const { item } = cleanupItems(t, dates, sources);

  return function render(v: MemoryCleanupView, historyOpen: boolean, reviewOpen: boolean) {
    const pending = v.pending;
    const legacy = v.enabled && v.smart === false;
    const header = (text: string) => `<summary>${text}${codexIcon("chevronRight")}</summary>`;
    setMessageHtml(
      body,
      `
    <div class="mc-control">
    <label><strong>${messageHtml(legacy ? "projects.cleanupSchedule" : "projects.cleanupSmart", {}, t)}</strong><input type="checkbox" role="switch" data-schedule ${v.enabled ? "checked" : ""} ${(v.running && !v.background) || (!v.available && !v.enabled) ? "disabled" : ""}></label>
    <p>${messageHtml(!v.available ? "projects.cleanupUnavailable" : legacy ? "projects.cleanupHint" : "projects.cleanupSmartHint", {}, t)}</p>
    <div class="mc-meta">${v.checked ? `<span>${codexIcon("clock")}${messageHtml("projects.cleanupChecked", { count: v.scanned }, t)} · ${escape(dates.format(v.checked))}</span>` : ""}<span>${messageHtml("projects.cleanupTotal", { count: v.automaticCount ?? 0 }, t)}</span></div>
    </div>
    ${v.failure === "timeout" ? messageHtml("projects.cleanupTimeout", {}, t) : v.failure === "output" ? messageHtml("projects.cleanupInvalid", {}, t) : v.failure === "runtime" ? messageHtml("projects.cleanupRuntime", {}, t) : v.failed ? messageHtml("projects.cleanupFailed", {}, t) : ""}
    ${v.resume && !v.running ? button("resume", messageHtml("projects.cleanupResume", {}, t)) : ""}
    ${
      v.running
        ? `<div class="mc-actions" role="status">${messageHtml("projects.cleanupWorking", {}, t)}${button("stop", messageHtml("projects.cleanupStop", {}, t))}</div>`
        : pending
          ? `
    <details data-review ${reviewOpen ? "open" : ""}>${header(messageHtml("projects.cleanupPreview", {}, t) + `<b class="mc-count">${v.suggestions ?? pending.items.length}</b>`)}
    <div class="mc-list"><p>${messageHtml("projects.cleanupBatch", { count: pending.items.length }, t)}</p>
    ${pending.items.map((c, i) => item(c, i)).join("")}
    <div class="mc-actions">${button("apply", messageHtml("projects.cleanupApply", {}, t), pending.id, true)}${(v.pendingCount ?? 0) > 1 ? button("later", messageHtml("projects.cleanupLaterBatch", {}, t), pending.id) : ""}${button("dismiss", messageHtml("projects.cleanupDismiss", {}, t), pending.id)}</div></div></details>`
          : `<div class="mc-actions">${v.checked && !v.failed ? messageHtml("projects.cleanupEmpty", {}, t) : ""}${button("scan", messageHtml("projects.cleanupScan", {}, t), "", !v.available)}${button("all", messageHtml("projects.cleanupAll", {}, t), "", !v.available || !!v.pendingCount)}</div>`
    }
    ${
      v.history.length
        ? `<details data-history ${historyOpen ? "open" : ""}>${header(messageHtml("projects.cleanupHistory", {}, t))}
    <div class="mc-list"><p>${messageHtml("projects.cleanupUndoHint", {}, t)}</p>
    ${v.history
      .map(
        (
          b,
        ) => `<details>${header(escape(dates.format(b.at)) + " · " + (b.undone ? messageHtml("projects.cleanupUndone", {}, t) : !b.items.length ? messageHtml("projects.cleanupExpired", {}, t) : b.automatic ? messageHtml("projects.cleanupAutomatic", {}, t) : messageHtml("projects.cleanupBatch", { count: b.items.length }, t)))}
    ${b.items.map((c, i) => item(c, i, true)).join("")}${b.blocked ? messageHtml("projects.cleanupLater", {}, t) : b.items.length ? button("undo", messageHtml("projects.cleanupUndo", {}, t), b.id, v.running) : ""}</details>`,
      )
      .join("")}
    ${v.page ? button("prev", messageHtml("projects.memoryTopicPrev", {}, t)) : ""} ${v.more ? button("next", messageHtml("projects.memoryTopicNext", {}, t)) : ""}</div></details>`
        : ""
    }`,
    );
  };
}
export function memoryCleanup(
  host: HTMLDetailsElement,
  path: string,
  t: Translate,
  request: ReturnType<typeof runtimeRequest>,
  sources: (e: MemoryEntry) => string,
  refresh: () => void,
) {
  const body = host.querySelector("section")!;
  let current: AbortController | undefined;
  let timer: number | undefined;
  let state: MemoryCleanupView | undefined;
  const render = cleanupRenderer(body, t, sources);

  let historyOpen = false;
  let reviewOpen = false;
  function cancel() {
    window.clearTimeout(timer);
    current?.abort();
  }
  async function load(action?: string, extra: Record<string, unknown> = {}) {
    if (body.querySelector("[data-history]")) historyOpen = !!body.querySelector("[data-history][open]");
    if (body.querySelector("[data-review]")) reviewOpen = !!body.querySelector("[data-review][open]");
    cancel();
    const controller = (current = new AbortController());
    if (!state || action) setMessageHtml(body, messageHtml("common.pageLoading", {}, t));
    try {
      const result = await request<MemoryCleanupView>(
        path + "memory-cleanup" + (extra.page ? "?page=" + Number(extra.page) : ""),
        action ? "POST" : "GET",
        action ? { revision: state?.revision, action, ...extra } : undefined,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const changed = state && state.automaticCount !== result.automaticCount;
      state = result;
      render(result, historyOpen, reviewOpen);
      if (changed || action === "apply" || action === "undo") refresh();
      if (result.running) timer = window.setTimeout(() => void load(), result.background ? 15000 : 2500);
    } catch {
      if (!controller.signal.aborted)
        setMessageHtml(
          body,
          messageHtml("projects.cleanupError", {}, t) + button("retry", messageHtml("common.retry", {}, t)),
        );
    }
  }
  host.ontoggle = () => {
    if (host.open) void load();
    else cancel();
  };
  body.onchange = (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    if (e.target.hasAttribute("data-schedule"))
      void load("schedule", { enabled: e.target.checked, smart: e.target.checked });
    else {
      const apply = body.querySelector<HTMLButtonElement>('[data-clean="apply"]');
      if (apply) apply.disabled = !body.querySelector("[data-choice]:checked");
    }
  };
  body.onclick = (e) => {
    const target = e.target instanceof Element ? e.target.closest<HTMLButtonElement>("[data-clean]") : null;
    if (!target) return;
    const action = target.dataset.clean;
    if (action === "next" || action === "prev") {
      void load(undefined, { page: (state?.page ?? 0) + (action === "next" ? 1 : -1) });
      return;
    }
    if (action === "later") {
      void load("apply", { id: target.dataset.id, choices: state?.pending?.items.map(() => null) });
      return;
    }
    const choices = state?.pending?.items.map((c, i) => {
      const input = body.querySelector<HTMLInputElement>(`[data-choice="${i}"]:checked`);
      return !input ? null : c.kind === "conflict" ? input.value : true;
    });
    void load(action === "retry" ? undefined : action, { id: target.dataset.id, choices });
  };
  return () => {
    host.open = false;
    cancel();
  };
}
