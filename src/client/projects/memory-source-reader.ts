import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type {
  MemoryRemovalImpact,
  MemorySourceLocation,
  MemorySourcePolicy,
} from "../../shared/project-memory/contracts.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { codexIcon } from "../core/codex-icons.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { localizeText, messageHtml, setMessageHtml, setOpaqueText } from "../i18n/index.js";
import { conversationHref, parseMemorySource } from "./memory-source-link.js";
import { confirmAction } from "../ui/confirmation-dialog.js";

export function createMemorySourceReader(t: Translate) {
  const api = runtimeRequest(t);
  let active: { host: HTMLElement; key: string; request: AbortController } | undefined;
  const m = (id: MessageId) => messageHtml(id, {}, t);

  function hide() {
    active?.request.abort();
    active = undefined;
  }

  function show(host: HTMLElement, url: URL, id: string) {
    const key = url.pathname + url.search;
    if (active?.host === host && active.key === key && host.querySelector(".memory-source-reader")) return;
    hide();
    const link = parseMemorySource(url, id);
    const request = new AbortController();
    active = { host, key, request };
    const back = link ? m("projects.memoryBackToProject") : m("common.projects");
    setMessageHtml(
      host,
      `<section class="project-overview memory-source-reader">
        <header class="memory-source-header">
          <a href="${escape(link?.back ?? "/projects")}" class="wb-button memory-source-back">${codexIcon("arrowLeft")}${back}</a>
          <a class="wb-button" data-memory-source-open href="${escape(link ? conversationHref(link.conversation) : "/tasks")}" hidden>${codexIcon("messageSquare")}${m("projects.memorySourceConversation")}</a>
        </header>
        <h1>${m("projects.memorySourcePosition")}</h1>
        <p data-memory-source-reader-status role="status"></p>
        <button type="button" class="wb-button" data-memory-source-retry hidden>${m("common.retry")}</button>
        <button type="button" class="wb-button" data-memory-source-withdraw hidden>${m("sessions.memoryWithdraw")}</button>
        <article class="memory-source-message" data-memory-original tabindex="-1" hidden>
          <header><h2 data-i18n-ignore></h2><time></time></header><div class="memory-source-body" data-i18n-ignore></div>
          <div data-memory-source-previews></div>
        </article>
      </section>`,
    );
    const status = host.querySelector<HTMLElement>("[data-memory-source-reader-status]")!;
    const retry = host.querySelector<HTMLButtonElement>("[data-memory-source-retry]")!;
    const message = host.querySelector<HTMLElement>("[data-memory-original]")!;
    const open = host.querySelector<HTMLAnchorElement>("[data-memory-source-open]")!;
    const withdraw = host.querySelector<HTMLButtonElement>("[data-memory-source-withdraw]")!;

    async function load() {
      if (request.signal.aborted) return;
      retry.hidden = true;
      message.hidden = true;
      open.hidden = true;
      withdraw.hidden = true;
      if (!link) {
        localizeText(status, "projects.memoryTerrainEvidenceUnavailable", {}, t);
        return;
      }
      localizeText(status, "common.pageLoading", {}, t);
      try {
        const params = new URLSearchParams({
          conversation: link.conversation,
          message: link.message,
          view: "location",
        });
        const data = await api<MemorySourceLocation>(
          "/api/projects/" + encodeURIComponent(link.project) + "/memory-source?" + params,
          "GET",
          undefined,
          AbortSignal.any([request.signal, AbortSignal.timeout(15000)]),
        );
        if (request.signal.aborted) return;
        if (data.message.id !== link.message) throw new Error();
        const heading = message.querySelector("h2")!;
        heading.hidden = !data.title || data.title === data.message.text;
        if (!heading.hidden) setOpaqueText(heading, data.title);
        const time = message.querySelector("time")!;
        const date = new Date(data.message.createdAt);
        time.dateTime = date.toISOString();
        time.textContent = new Intl.DateTimeFormat(document.documentElement.lang, {
          dateStyle: "medium",
          timeStyle: "short",
        }).format(date);
        message.dataset.memoryMessageId = data.message.id;
        setOpaqueText(message.querySelector(".memory-source-body"), data.message.text);
        const previews = message.querySelector<HTMLElement>("[data-memory-source-previews]")!;
        previews.replaceChildren();
        for (const preview of data.previews ?? []) {
          if (
            preview.mimeType !== "image/jpeg" ||
            preview.base64.length > 32768 ||
            !/^[A-Za-z0-9+/]+={0,2}$/u.test(preview.base64)
          )
            continue;
          const image = document.createElement("img");
          image.src = "data:image/jpeg;base64," + preview.base64;
          image.alt = preview.name;
          image.style.maxWidth = "100%";
          previews.append(image);
        }
        if (data.retained) localizeText(status, "projects.memorySourceRetained", {}, t);
        else setOpaqueText(status, "");
        message.hidden = false;
        open.href = data.nativeConversationId
          ? "/task/" + encodeURIComponent(data.nativeConversationId)
          : conversationHref(link.conversation);
        open.hidden = !!data.retained;
        withdraw.hidden = !data.retained;
        message.focus({ preventScroll: true });
        message.scrollIntoView({ block: "nearest" });
      } catch (error) {
        if (request.signal.aborted) return;
        const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
        const missing = code === "notFound" || code === "forbidden";
        localizeText(status, missing ? "projects.memoryTerrainEvidenceUnavailable" : "harness.errorUnavailable", {}, t);
        retry.hidden = missing;
      }
    }
    retry.onclick = () => void load();
    withdraw.onclick = async () => {
      if (!link || withdraw.disabled || request.signal.aborted) return;
      withdraw.disabled = true;
      const source = "/api/personal/harness/conversations/" + encodeURIComponent(link.conversation);
      try {
        const [policy, impact] = await Promise.all([
          api<{ source: MemorySourcePolicy }>(source + "/memory-policy", "GET", undefined, request.signal),
          api<MemoryRemovalImpact>(source + "/memory-removal-impact", "GET", undefined, request.signal),
        ]);
        if (
          request.signal.aborted ||
          !(await confirmAction({
            title: "sessions.memoryWithdraw",
            message: "projects.memorySourceRetained",
            detailMessage: "sessions.memoryWithdrawImpact",
            detailValues: {
              stops: impact.stops,
              retains: impact.retains,
              recovers: impact.recovers,
              pauses: impact.pauses,
            },
            confirmText: "sessions.memoryWithdraw",
            returnFocus: withdraw,
          }))
        )
          return;
        await api(
          source + "/memory-policy",
          "PATCH",
          { revision: policy.source.revision, revoke: true, impactToken: impact.token },
          request.signal,
        );
        if (request.signal.aborted) return;
        localizeText(status, "sessions.memoryWithdrawn", {}, t);
        withdraw.hidden = true;
        message.hidden = true;
      } catch (error) {
        if (!request.signal.aborted)
          setOpaqueText(status, error instanceof Error ? error.message : t("harness.errorUnavailable"));
      } finally {
        withdraw.disabled = false;
      }
    };
    void load();
  }

  return { show, hide };
}
