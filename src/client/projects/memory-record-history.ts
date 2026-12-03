import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageParameters, Translate } from "../../shared/i18n/messages.js";
import type {
  MemoryDetail,
  MemoryEntry,
  MemoryTransition,
  MemoryVersion,
} from "../../shared/project-memory/contracts.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import type { runtimeRequest } from "../runtime-access/request.js";

const historyLabels: Record<MemoryTransition, keyof MessageParameters> = {
  recorded: "projects.memoryHistoryRecorded",
  corroborated: "projects.memoryHistoryCorroborated",
  conflict: "projects.memoryHistoryConflict",
  replaced: "projects.memoryHistoryReplaced",
  recovered: "projects.memoryHistoryRecovered",
  sourceWithdrawn: "projects.memoryHistorySourceWithdrawn",
  withdrawn: "projects.memoryHistoryWithdrawn",
};

export function createMemoryRecordHistory({
  t,
  path,
  request,
  sourceList,
  onMissing,
}: {
  t: Translate;
  path: () => string;
  request: ReturnType<typeof runtimeRequest>;
  sourceList: (entry: MemoryEntry) => string;
  onMissing: () => void;
}) {
  const requests = new Map<HTMLDetailsElement, AbortController>();

  function historyMarkup(versions: MemoryVersion[]) {
    const dates = new Intl.DateTimeFormat(document.documentElement.lang, { dateStyle: "medium", timeStyle: "short" });
    return versions
      .filter(({ reason, entry }) => reason !== "conflict" && entry?.state !== "conflict")
      .map(
        ({ changedAt, reason, entry }) =>
          `<li class="project-memory-version"><div><strong>${messageHtml(historyLabels[reason], {}, t)}</strong>
       <time datetime="${new Date(changedAt).toISOString()}">${escape(dates.format(changedAt))}</time></div>
       ${entry?.value ? `<code data-i18n-ignore>${escape(entry.value)}</code>` : ""}
       ${entry && (entry.sources.length || entry.packages?.length || entry.manual?.length) ? sourceList(entry) : ""}</li>`,
      )
      .join("");
  }
  async function loadHistory(details: HTMLDetailsElement, before?: number) {
    const timeline = details.querySelector<HTMLOListElement>("[data-memory-versions]")!;
    const historyStatus = details.querySelector<HTMLElement>("[data-memory-history-status]")!;
    const button = details.querySelector<HTMLButtonElement>("button")!;
    requests.get(details)?.abort();
    const requestState = new AbortController();
    requests.set(details, requestState);
    button.hidden = true;
    historyStatus.textContent = t("common.pageLoading");
    try {
      const data = await request<MemoryDetail>(
        path() + "memory/" + details.dataset.memoryHistory + (before === undefined ? "" : "?before=" + before),
        "GET",
        undefined,
        requestState.signal,
      );
      if (requestState.signal.aborted || !details.isConnected || !details.open) return;
      if (before === undefined) setMessageHtml(timeline, "");
      const nextItems = document.createElement("ol");
      setMessageHtml(nextItems, historyMarkup(data.versions));
      timeline.append(...Array.from(nextItems.children));
      historyStatus.textContent = timeline.childElementCount ? "" : t("projects.memoryHistoryEmpty");
      button.hidden = data.next === null;
      if (data.next !== null) {
        setMessageHtml(button, messageHtml("projects.memoryOlder", {}, t));
        button.onclick = () => void loadHistory(details, data.next!);
      }
    } catch (error) {
      if (requestState.signal.aborted || !details.isConnected || !details.open) return;
      if (error && typeof error === "object" && "code" in error && error.code === "notFound") {
        onMissing();
      } else {
        historyStatus.textContent = error instanceof Error ? error.message : t("harness.errorUnavailable");
        setMessageHtml(button, messageHtml("common.retry", {}, t));
        button.hidden = false;
        button.onclick = () => void loadHistory(details, before);
      }
    } finally {
      if (requests.get(details) === requestState) requests.delete(details);
    }
  }

  function expanded(list: HTMLElement) {
    return new Set(
      [...list.querySelectorAll<HTMLDetailsElement>("[data-memory-history][open]")].map(
        (details) => details.dataset.memoryHistory,
      ),
    );
  }

  function cancel() {
    for (const request of requests.values()) request.abort();
    requests.clear();
  }

  function bind(list: HTMLElement, openHistory: ReturnType<typeof expanded>) {
    for (const details of list.querySelectorAll<HTMLDetailsElement>("[data-memory-history]")) {
      details.ontoggle = () => {
        if (details.open) void loadHistory(details);
        else {
          requests.get(details)?.abort();
          setMessageHtml(details.querySelector<HTMLOListElement>("[data-memory-versions]")!, "");
        }
      };
      if (openHistory.has(details.dataset.memoryHistory)) details.open = true;
    }
  }

  function markup(entry: MemoryEntry) {
    if (entry.episode) return "";
    return `<details data-memory-history="${escape(entry.id)}"><summary>${messageHtml("projects.memoryHistory", {}, t)}</summary>
        <p data-memory-history-status role="status"></p><ol data-memory-versions></ol>
        <button class="wb-button" type="button" hidden>${messageHtml("projects.memoryOlder", {}, t)}</button>
      </details>`;
  }

  return { expanded, cancel, bind, markup };
}
