import { memoryCleanup } from "./memory-cleanup.js";
import type { MemoryEntry, MemoryTopicPage } from "../../shared/project-memory/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import type { runtimeRequest } from "../runtime-access/request.js";
import type { createMemoryRecordHistory } from "./memory-record-history.js";
import { codexIcon } from "../core/codex-icons.js";
import { rememberMemoryBrowse } from "./memory-source-link.js";

export function mountMemoryTopics(
  host: HTMLElement,
  project: string,
  path: string,
  t: Translate,
  request: ReturnType<typeof runtimeRequest>,
  history: ReturnType<typeof createMemoryRecordHistory>,
  sources: (e: MemoryEntry) => string,
  initial = "",
) {
  let current: AbortController | undefined;
  let topic = initial,
    offset = 0,
    search = "";
  const name = (s: string) => (s ? escape(s) : messageHtml("projects.memoryTopicOther", {}, t));
  const dates = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: "medium" });
  const date = (v?: number) => (v ? escape(dates.format(v)) : "");
  setMessageHtml(
    host,
    `<details class="memory-cleanup"><summary>${codexIcon("sparkles")} ${messageHtml("projects.cleanupCenter", {}, t)}${codexIcon("chevronRight")}</summary><section></section></details><form class="memory-topic-search wb-form"><label class="wb-field"><input type="search" maxlength="160" aria-label="${escape(t("projects.memoryTopicSearch"))}" placeholder="${escape(t("projects.memoryTopicSearch"))}"></label><button type="submit" class="wb-button">${messageHtml("projects.memorySearchSubmit", {}, t)}</button></form><div data-topic-body aria-live="polite"></div>`,
  );
  const body = host.querySelector<HTMLElement>("[data-topic-body]")!,
    input = host.querySelector("input")!;
  async function load() {
    current?.abort();
    history.cancel();
    const controller = (current = new AbortController());
    const params = new URLSearchParams({ view: "topics", offset: String(offset), q: search, topic });
    setMessageHtml(body, messageHtml("common.pageLoading", {}, t));
    try {
      const page = await request<MemoryTopicPage>(path + "memory?" + params, "GET", undefined, controller.signal);
      if (controller.signal.aborted) return;
      const trail = page.path
        .map(
          (p) =>
            `<button type="button" class="wb-button" data-branch="${escape(p.id)}" data-i18n-ignore>${name(p.name)}</button>`,
        )
        .join("");
      const cards = page.topics
        .map(
          (item) => `<button type="button" class="memory-topic-card" data-branch="${escape(item.id)}">
<strong data-i18n-ignore>${name(item.name)}</strong><b>${item.count}</b>
<span class="memory-topic-excerpt" data-i18n-ignore>${escape(item.recent)}</span><time>${date(item.updatedAt)}</time>${codexIcon("chevronRight")}</button>`,
        )
        .join("");
      const facts = page.entries
        .map(
          (
            entry,
          ) => `<article class="project-memory-entry"><header><h3 data-i18n-ignore>${escape(entry.title || entry.key)}</h3><span>${date(entry.recordedAt)}</span></header>
<small data-i18n-ignore>${escape(entry.annotations?.path.join(" / ") || "")}</small>
<p data-i18n-ignore>${escape(entry.value ?? "")}</p>
<details><summary>${messageHtml("projects.memorySources", {}, t)}</summary>${sources(entry)}</details>${history.markup(entry)}</article>`,
        )
        .join("");
      setMessageHtml(
        body,
        `<div class="memory-topic-trail"><button type="button" class="wb-button" data-branch="">${messageHtml("projects.memoryTopicAll", {}, t)}</button>${trail}<strong>${messageHtml("projects.memoryTopicCount", { count: page.total }, t)}</strong></div>
<div class="memory-topic-grid">${cards}</div>${facts}
${page.total ? "" : messageHtml(search ? "projects.memorySearchEmpty" : "projects.memoryPersonalEmpty", {}, t)}
<div class="memory-topic-trail">${page.previous === null ? "" : `<button class="wb-button" data-page="${page.previous}">${messageHtml("projects.memoryTopicPrev", {}, t)}</button>`}
${page.next === null ? "" : `<button class="wb-button" data-page="${page.next}">${messageHtml("projects.memoryTopicNext", {}, t)}</button>`}</div>`,
      );
      history.bind(body, new Set());
    } catch {
      if (!controller.signal.aborted)
        setMessageHtml(
          body,
          `<button type="button" class="wb-button" data-page="${offset}">${messageHtml("common.retry", {}, t)}</button>`,
        );
    }
  }
  const closeCleanup = memoryCleanup(host.querySelector("details")!, path, t, request, sources, () => {
    topic = search = input.value = "";
    offset = 0;
    show();
  });
  function show() {
    rememberMemoryBrowse(project, { mode: "topics", topic: topic || undefined });
    void load();
  }
  body.onclick = (e) => {
    const target =
      e.target instanceof Element ? e.target.closest<HTMLButtonElement>("[data-branch],[data-page]") : null;
    if (!target) return;
    if (target.dataset.branch !== undefined) {
      topic = target.dataset.branch;
      search = input.value = "";
    }
    offset = Number(target.dataset.page ?? 0);
    show();
    host.scrollIntoView({ block: "nearest" });
  };
  host.querySelector("form")!.onsubmit = (e) => {
    e.preventDefault();
    search = input.value.trim();
    offset = 0;
    show();
  };
  input.oninput = () => {
    if (!input.value && search) {
      search = "";
      offset = 0;
      show();
    }
  };
  return {
    show,
    hide() {
      closeCleanup();
      current?.abort();
      history.cancel();
    },
  };
}
