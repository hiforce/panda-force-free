import type { MemoryEntry } from "../../shared/project-memory/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { messageHtml } from "../i18n/index.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { memoryPackageSources } from "./memory-packages.js";
import { memorySourceHref, type MemoryBrowse } from "./memory-source-link.js";

/** Inline evidence belongs to the currently selected place and expanded source. */
export function createMemoryEvidencePreview(t: Translate, path: string, project: string) {
  const api = runtimeRequest(t);
  const m = (key: MessageId) => messageHtml(key, {}, t);
  let active: { source: HTMLDetailsElement; request: AbortController } | undefined;
  function cancel() {
    active?.request.abort();
    active = undefined;
  }

  function sources(entry: MemoryEntry, browse: MemoryBrowse) {
    const links = new Map(entry.sources.map((source) => [source.messageId, source]));
    return `<ul class="memory-place-sources">${Array.from(
      links.values(),
      ({ conversationId, messageId }, index) => `<li><details data-memory-source-message="${escape(messageId)}"
       data-memory-source-conversation="${escape(conversationId)}"><summary>${m("projects.memoryTerrainOpenEvidence")}
       ${links.size > 1 ? `<span>${index + 1}</span>` : ""}</summary><blockquote data-memory-source-content hidden data-i18n-ignore></blockquote>
       <p data-memory-source-status role="status" hidden></p>
       <a href="${escape(memorySourceHref(project, { conversationId, messageId }, browse))}">${m("projects.memorySourcePosition")}</a></details></li>`,
    ).join(
      "",
    )}${memoryPackageSources(t, entry.packages, entry)}${entry.manual?.length ? `<li>${m("projects.memoryManualSource")}</li>` : ""}</ul>`;
  }

  function bind(detail: HTMLElement) {
    for (const source of detail.querySelectorAll<HTMLDetailsElement>("[data-memory-source-message]")) {
      source.ontoggle = async () => {
        if (!source.isConnected) return;
        const quote = source.querySelector<HTMLElement>("[data-memory-source-content]")!;
        const info = source.querySelector<HTMLElement>("[data-memory-source-status]")!;
        quote.textContent = "";
        quote.hidden = true;
        info.hidden = !source.open;
        if (!source.open) {
          if (active?.source === source) cancel();
          return;
        }
        for (const other of detail.querySelectorAll<HTMLDetailsElement>("[data-memory-source-message][open]"))
          if (other !== source) other.open = false;
        cancel();
        const current = new AbortController();
        active = { source, request: current };
        info.textContent = t("common.pageLoading");
        const params = new URLSearchParams({
          message: source.dataset.memorySourceMessage!,
          conversation: source.dataset.memorySourceConversation!,
        });
        try {
          const { text } = await api<{ text: string }>(
            path + "memory-source?" + params,
            "GET",
            undefined,
            current.signal,
          );
          if (current.signal.aborted || !source.open || !source.isConnected) return;
          quote.textContent = text;
          quote.hidden = false;
          info.hidden = true;
        } catch {
          if (!current.signal.aborted && source.open && source.isConnected)
            info.textContent = t("projects.memoryTerrainEvidenceUnavailable");
        } finally {
          if (active?.request === current) active = undefined;
        }
      };
    }
  }

  return { sources, bind, cancel };
}
