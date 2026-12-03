import { escapeHtml as escape } from "../../shared/html.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { MemorySessionDetail } from "../../shared/project-memory/contracts.js";
import { memoryDisplayName } from "../../shared/project-memory/language.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { memoryPackageSources, type createMemoryPackages } from "../projects/memory-packages.js";
import { memorySourceHref, memoryTeamLink } from "../projects/memory-source-link.js";
import type { runtimeRequest } from "../runtime-access/request.js";
import { mountMemoryBackfill } from "./memory-backfill.js";

export function mountMemoryDetails({
  detail,
  body,
  id,
  projectId,
  url,
  t,
  request,
  signal,
  showMaterial,
  changed,
  showError,
  dismiss,
}: {
  detail: MemorySessionDetail;
  body: HTMLElement;
  id: string;
  projectId: string;
  url: string;
  t: Translate;
  request: ReturnType<typeof runtimeRequest>;
  signal: AbortSignal;
  showMaterial: ReturnType<typeof createMemoryPackages>["showMaterial"];
  changed?: () => void;
  showError: (error: unknown) => void;
  dismiss: () => void;
}) {
  const m = (id: MessageId) => messageHtml(id, {}, t);
  const sourceLink = (source: { conversationId: string; messageId: string }) =>
    `<a data-session-memory-source href="${escape(memorySourceHref(projectId, source))}">${m("projects.memorySourcePosition")}</a>`;
  const bindSourceLinks = (host: HTMLElement) => {
    for (const link of host.querySelectorAll<HTMLAnchorElement>("[data-session-memory-source]"))
      link.onclick = (event) => {
        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) dismiss();
      };
  };
  function renderContributions(host: HTMLElement, contributions: MemorySessionDetail["contributions"]) {
    const entries = contributions.entries
      .filter(({ state }) => state === "active")
      .map((entry) => {
        const links = entry.sources.filter((source) => source.conversationId === id).map(sourceLink);
        return `<li><strong data-i18n-ignore>${escape(entry.title ?? memoryDisplayName(entry.key))}</strong> <span data-i18n-ignore>${escape(entry.scope)}</span>
        <code data-i18n-ignore>${escape(entry.value ?? "")}</code>
        ${links.length ? `<ul><li>${links.join("</li><li>")}</li></ul>` : ""}</li>`;
      })
      .join("");
    setMessageHtml(
      host,
      `${entries ? `<ul>${entries}</ul>` : `<p>${m("sessions.memoryNoContribution")}</p>`}
      ${contributions.pending ? `<p>${messageHtml("sessions.memoryPending", { count: contributions.pending }, t)}</p>` : ""}
      ${contributions.failed ? `<p>${messageHtml("sessions.memoryFailed", { count: contributions.failed }, t)}</p><button class="wb-button" type="button" data-retry-memory>${m("common.retry")}</button>` : ""}`,
    );
    bindSourceLinks(host);
    const retry = host.querySelector<HTMLButtonElement>("[data-retry-memory]");
    if (retry)
      retry.onclick = async () => {
        if (retry.disabled || signal.aborted) return;
        retry.disabled = true;
        try {
          await request(url + "/memory-refresh", "POST", {}, signal);
          const latest = await request<MemorySessionDetail>(url + "/memory", "GET", undefined, signal);
          if (!signal.aborted) {
            renderContributions(host, latest.contributions);
            host.querySelector<HTMLElement>("[data-retry-memory], a")?.focus({ preventScroll: true });
          }
        } catch (error) {
          showError(error);
          retry.disabled = false;
        }
      };
  }

  const { contributions, recalls } = detail;

  const recallsMarkup = recalls
    .map((recall, recallIndex) => {
      if (recall.status === "indexUnavailable") return `<li>${m("sessions.memoryRecallIndexUnavailable")}</li>`;
      const label = recall.status === "sent" ? "sessions.memoryRecallSent" : "sessions.memoryRecallPossible";
      const sources = new Map(
        recall.references.flatMap((reference) =>
          reference.sources.map((source) => [source.messageId, source] as const),
        ),
      );
      const links = [...sources.values()].map(sourceLink);
      const packages = memoryPackageSources(t, [
        ...new Set(recall.references.flatMap((reference) => reference.packages ?? [])),
      ]);
      const shared = recall.references
        .filter((reference) => reference.team)
        .map(
          (reference) =>
            `<li><a data-session-memory-source href="${escape(memoryTeamLink(projectId, reference.id))}">${m("projects.memoryTeamTitle")}</a></li>`,
        )
        .join("");
      const materials = recall.references
        .map(({ material, visual }, index) =>
          material
            ? `<li><button type="button" class="memory-material-link" aria-haspopup="dialog"
          data-recalled-material="${recallIndex}:${index}" data-i18n-ignore>${escape(material.material.title)}</button>${material.recognition === "ocr" ? ` <small>${m("projects.memoryMaterialRecognizedText")}</small>` : ""}${visual && recall.status === "sent" ? ` <small>${m("sessions.memoryRecallVisual")}</small>` : ""}</li>`
            : "",
        )
        .join("");
      const manual = recall.references.some((reference) => reference.manual?.length)
        ? `<li>${m("projects.memoryManualSource")}</li>`
        : "";
      return `<li>${m(label)}${links.length || packages || materials || shared || manual ? `<ul>${links.map((link) => `<li>${link}</li>`).join("")}${packages}${materials}${shared}${manual}</ul>` : ` <span>${m("sessions.memoryRecallWithdrawn")}</span>`}</li>`;
    })
    .join("");
  setMessageHtml(
    body,
    `<section><h3>${m("sessions.memoryContributed")}</h3><div data-memory-contribution-results></div>
    <details class="session-memory-backfill" data-memory-backfill></details>
  </section>
  <section><h3>${m("sessions.memoryUsed")}</h3>${recallsMarkup ? `<ul>${recallsMarkup}</ul>` : `<p>${m("sessions.memoryNoRecall")}</p>`}</section>`,
  );
  const results = body.querySelector<HTMLElement>("[data-memory-contribution-results]")!;
  renderContributions(results, contributions);
  bindSourceLinks(body);
  const backfill = body.querySelector<HTMLDetailsElement>("[data-memory-backfill]")!;
  mountMemoryBackfill(backfill, url + "/memory-backfill", t, request, signal, async () => {
    const latest = await request<MemorySessionDetail>(url + "/memory", "GET", undefined, signal).catch(() => null);
    if (latest && !signal.aborted) {
      renderContributions(results, latest.contributions);
      changed?.();
    }
  });
  for (const trigger of body.querySelectorAll<HTMLButtonElement>("[data-recalled-material]")) {
    trigger.onclick = () => {
      const indices = trigger.dataset.recalledMaterial!.split(":").map(Number);
      const material = recalls[indices[0]!]?.references[indices[1]!]?.material;
      if (material) showMaterial(projectId, material, trigger);
    };
  }
  return backfill;
}
