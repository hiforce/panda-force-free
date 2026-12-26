import type { DataView } from "../../shared/data-view.js";
import type { SessionSummary } from "../../shared/engine/types.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { WorkbenchRoute } from "../../shared/workbench-routes.js";
import { escapeHtml as escape } from "../../shared/html.js";
import type { BusinessProjects } from "../contracts/project-ports.js";
import { createSessionListHistory, SESSION_PAGE_SIZE } from "../conversation-history/discovery.js";
import { threadLastActivityAt } from "../conversation-history/policy.js";
import { formatActivityAge } from "../conversation-presentation/activity-age.js";
import { codexIcon } from "../core/codex-icons.js";
import { findElement } from "../core/dom.js";
import { getBrowserI18n, messageAttributes, messageHtml, setMessageHtml } from "../i18n/index.js";
import { captureRenderFocus, restoreRenderFocus } from "../ui/render-focus.js";

export type SessionRowStatus = (session: DataView<SessionSummary>) => MessageId;
export interface SessionListCriteria {
  readonly route: WorkbenchRoute;
  readonly query: string;
  readonly filter: string;
}

export function sessionRows(
  list: readonly DataView<SessionSummary>[],
  options: { t: Translate; catalog: Pick<BusinessProjects, "projectForSession">; status: SessionRowStatus },
  projectId = "",
  showProjectFolder = false,
) {
  const { t, catalog, status } = options;
  const showLocation = !projectId || showProjectFolder;
  if (!list.length)
    return `<div class="wb-empty"><strong>${messageHtml("workbench.noSessionsFound", undefined, t)}</strong><p>${messageHtml("workbench.createASessionOrChangeYourFiltersToGetStarted", undefined, t)}</p></div>`;
  const { locale } = getBrowserI18n();
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  const now = Date.now();
  return `<div class="wb-task-list${projectId ? " project-session-list" : ""}"${showProjectFolder ? " data-working-folders" : ""}><div class="wb-task-columns" aria-hidden="true">
    <span>${messageHtml("common.sessionName", undefined, t)}</span>
    ${showLocation ? `<span>${messageHtml(projectId ? "common.workingFolder" : "common.project", undefined, t)}</span>` : ""}
    ${projectId ? "" : `<span class="wb-task-model">${messageHtml("common.model", undefined, t)}</span>`}
    <span>${messageHtml("common.sessionStatus", undefined, t)}</span>
    <span>${messageHtml("sessions.recentActivity", undefined, t)}</span>
    </div><div role="list">${list
      .map((thread) => {
        const id = escape(thread.id);
        const title =
          (thread.name || thread.preview || "").replace(/\s+/g, " ").trim() || t("workbench.untitledSession");
        const project = projectId ? undefined : catalog.projectForSession(thread.id);
        const folder = thread.cwd || t("common.noWorkingFolder");
        const segments = thread.cwd?.split("/").filter(Boolean) ?? [];
        const shortFolder = segments.length > 3 ? `…/${segments.slice(-2).join("/")}` : folder;
        const model = thread.threadSettings?.model || thread.model || "—";
        const activity = threadLastActivityAt(thread);
        const date = new Date(activity * 1000);
        const time =
          activity && Number.isFinite(date.getTime())
            ? `<time class="wb-task-activity" datetime="${date.toISOString()}" title="${escape(dateFormat.format(date))}" data-i18n-ignore>${escape(formatActivityAge(activity, { locale, now }))}</time>`
            : `<span class="wb-task-activity" ${messageAttributes("aria-label", "sessions.activityTimeUnavailable", undefined, t)}>—</span>`;
        const state = status(thread);
        return `<div class="wb-session-entry" role="listitem">
        <button type="button" id="wbOpenSession-${id}" class="wb-task-row" data-wb="task" data-id="${id}">
          <strong class="wb-task-title" title="${escape(title)}" data-i18n-ignore>${escape(title)}</strong>
          ${
            showLocation
              ? `<span class="wb-task-location" title="${escape([project?.name, folder].filter(Boolean).join(" · "))}" data-i18n-ignore>
            ${project ? `<span class="wb-task-project">${escape(project.name)}</span>` : projectId ? "" : `<span class="wb-task-unassigned">${escape(t("common.unassigned"))}</span>`}
            <span class="wb-task-folder">${escape(shortFolder)}</span>
          </span>`
              : ""
          }
          ${projectId ? "" : `<span class="wb-task-model" title="${escape(model)}" data-i18n-ignore>${escape(model)}</span>`}
          <span class="wb-task-state" data-status="${state}">${messageHtml(state, undefined, t)}</span>
          ${time}
        </button>
        <button type="button" id="wbSessionOptions-${id}" class="icon-button wb-session-association" data-wb="session-options" data-id="${id}" aria-haspopup="menu" aria-expanded="false" ${messageAttributes("aria-label", "sessions.sessionOptionsForTitle", { title }, t)} ${messageAttributes("title", "sessions.sessionOptions", undefined, t)}>${codexIcon("ellipsis")}</button>
      </div>`;
      })
      .join("")}</div></div>`;
}

export function sessionPageControls(
  t: Translate,
  page: number,
  total: number,
  more: boolean,
  { busy = false, failed = false, compact = false } = {},
) {
  const previous = page > 0;
  const next = (page + 1) * SESSION_PAGE_SIZE < total || more;
  if (!previous && !next && (compact || (!busy && !failed))) return "";
  return `<nav class="wb-session-pages${compact ? " compact" : ""}" ${messageAttributes("aria-label", "sessions.browseSessions", undefined, t)}>
    ${compact ? "" : `<span role="status">${busy ? messageHtml("workbench.loadingSessions", undefined, t) : failed ? messageHtml("errors.couldNotLoadSessions", undefined, t) : ""}</span>`}
    ${failed && !compact ? `<button type="button" class="wb-button" data-session-page="retry">${messageHtml("common.retry", undefined, t)}</button>` : ""}
    <button type="button" class="wb-button wb-session-page-step" data-session-page="previous" ${!previous || busy ? "disabled" : ""} ${messageAttributes("aria-label", "notifications.previous", undefined, t)}>${codexIcon("chevronLeft")}</button>
    ${more ? messageHtml("notifications.page", { number: page + 1 }, t) : messageHtml("projects.pagePosition", { page: page + 1, pages: Math.max(1, Math.ceil(total / SESSION_PAGE_SIZE)) }, t)}
    <button type="button" class="wb-button wb-session-page-step" data-session-page="next" ${!next || busy ? "disabled" : ""} ${messageAttributes("aria-label", "notifications.next", undefined, t)}>${codexIcon("chevronRight")}</button>
  </nav>`;
}

export function focusSessionPage(content: HTMLElement, selector: string) {
  const first = findElement(selector + " .wb-task-row");
  if (!first) return;
  first.focus({ preventScroll: true });
  content.closest(".workbench-view")?.scrollTo({ top: 0 });
}

/** Holds the all-sessions cursor, retry intent and live result focus independently of the shell. */
export class WorkbenchSessionPages {
  private readonly history: ReturnType<typeof createSessionListHistory>;
  private page = 0;
  private criteria = "";
  private request = 0;
  private busy = false;
  private failed?: { target: number; move: boolean };
  private delay?: ReturnType<typeof setTimeout>;
  constructor(
    private readonly content: HTMLElement,
    private readonly viewState: SessionListCriteria,
    private readonly catalog: Pick<
      BusinessProjects,
      "history" | "sessions" | "wasHistorySessionRemoved" | "projectForSession"
    >,
    private readonly surface: {
      t: Translate;
      status: SessionRowStatus;
      rows(sessions: readonly DataView<SessionSummary>[]): string;
      rendered(): void;
    },
  ) {
    this.history = createSessionListHistory((cursor) => catalog.history({ cursor }));
  }
  private matchingTasks() {
    const q = this.viewState.query.trim().toLocaleLowerCase();
    return this.history.rows(this.catalog.sessions(), this.catalog.wasHistorySessionRemoved).filter((thread) => {
      if (this.viewState.filter !== "all" && this.surface.status(thread) !== this.viewState.filter) return false;
      if (!q) return true;
      const project = this.catalog.projectForSession(thread.id);
      return [
        thread.name,
        thread.preview,
        thread.cwd,
        project?.name,
        project?.code,
        thread.threadSettings?.model || thread.model,
      ]
        .join(" ")
        .toLocaleLowerCase()
        .includes(q);
    });
  }

  private paint() {
    const results = findElement("#wbTaskResults");
    if (!results || this.viewState.route.page !== "tasks") return;
    const list = this.matchingTasks();
    if (!this.history.hasMore)
      this.page = Math.min(this.page, Math.max(0, Math.ceil(list.length / SESSION_PAGE_SIZE) - 1));
    const page = list.slice(this.page * SESSION_PAGE_SIZE, (this.page + 1) * SESSION_PAGE_SIZE);
    setMessageHtml(
      findElement("#wbSessionCount"),
      sessionPageControls(this.surface.t, this.page, list.length, this.history.hasMore, {
        busy: this.busy,
        compact: true,
      }) || messageHtml("sessions.count", { count: list.length }, this.surface.t),
    );
    const focus = captureRenderFocus(results);
    const active = document.activeElement;
    const step = active instanceof HTMLElement && results.contains(active) ? active.dataset.sessionPage : undefined;
    results.setAttribute("aria-busy", String(this.busy));
    setMessageHtml(
      results,
      (page.length || (!this.busy && !this.failed && !this.history.hasMore) ? this.surface.rows(page) : "") +
        sessionPageControls(this.surface.t, this.page, list.length, this.history.hasMore, {
          busy: this.busy,
          failed: Boolean(this.failed),
        }),
    );
    if (step) findElement(`[data-session-page="${CSS.escape(step)}"]:enabled`, results)?.focus({ preventScroll: true });
    else restoreRenderFocus(results, focus);
    this.surface.rendered();
  }

  private async load(target: number, move = false) {
    const request = ++this.request;
    let moved = false;
    this.busy = true;
    this.failed = undefined;
    this.paint();
    try {
      while (
        request === this.request &&
        this.viewState.route.page === "tasks" &&
        this.history.hasMore &&
        (!this.history.initialized || this.matchingTasks().length <= (target + 1) * SESSION_PAGE_SIZE)
      )
        await this.history.more();
      if (
        request === this.request &&
        this.viewState.route.page === "tasks" &&
        move &&
        this.matchingTasks().length > target * SESSION_PAGE_SIZE
      ) {
        this.page = target;
        moved = true;
      }
    } catch {
      if (request === this.request) this.failed = { target, move };
    } finally {
      if (request === this.request) {
        this.busy = false;
        this.paint();
        if (moved) focusSessionPage(this.content, "#wbTaskResults");
        else if (move && this.failed)
          findElement('#wbTaskResults [data-session-page="retry"]')?.focus({ preventScroll: true });
      }
    }
  }

  render() {
    const criteria = JSON.stringify([this.viewState.query.trim().toLocaleLowerCase(), this.viewState.filter]);
    const changed = criteria !== this.criteria;
    if (changed) {
      this.criteria = criteria;
      this.page = 0;
      this.failed = undefined;
    }
    if (
      changed ||
      (!this.busy &&
        !this.failed &&
        this.history.hasMore &&
        (!this.history.initialized || this.matchingTasks().length <= (this.page + 1) * SESSION_PAGE_SIZE))
    ) {
      this.request++;
      this.busy = true;
      clearTimeout(this.delay);
      this.delay = setTimeout(
        () => {
          if (this.viewState.route.page === "tasks") void this.load(this.page);
          else this.busy = false;
        },
        changed && this.history.initialized && this.viewState.query.trim() ? 220 : 0,
      );
    }
    this.paint();
  }

  leave() {
    if (!this.busy) return;
    this.request++;
    this.busy = false;
    clearTimeout(this.delay);
  }

  step(action: string) {
    const step = action === "previous" ? -1 : 1;
    if (this.busy) return;
    const target = Math.max(0, this.page + step);
    if (action === "retry") {
      if (this.failed) void this.load(this.failed.target, this.failed.move);
    } else if (step < 0 || this.matchingTasks().length > (target + 1) * SESSION_PAGE_SIZE || !this.history.hasMore) {
      this.page = target;
      this.paint();
      focusSessionPage(this.content, "#wbTaskResults");
    } else void this.load(target, true);
  }
}
