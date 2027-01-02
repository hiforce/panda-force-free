import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import type { MemoryRemovalImpact, MemorySessionPolicy } from "../../shared/project-memory/contracts.js";
import { escapeHtml as escape } from "../../shared/html.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import type { runtimeRequest } from "../runtime-access/request.js";
import { confirmAction } from "../ui/confirmation-dialog.js";

import { historyChoice, historyRequest } from "./memory-backfill.js";
export function mountMemoryPolicy({
  settings,
  body,
  status,
  url,
  t,
  request,
  signal,
  changed,
  showError,
}: {
  settings: MemorySessionPolicy;
  body: HTMLElement;
  status: HTMLElement;
  url: string;
  t: Translate;
  request: ReturnType<typeof runtimeRequest>;
  signal: AbortSignal;
  changed?: () => void;
  showError: (error: unknown) => void;
}) {
  const m = (id: MessageId) => messageHtml(id, {}, t);
  const field = (name: "write" | "recall", label: MessageId, value: boolean | null, inherited: boolean) => {
    // The options use plain text so the native picker can render them consistently.
    const choice = (key: MessageId, v: string, selected: boolean) =>
      `<option value="${v}" ${selected ? "selected" : ""}>${escape(t(key))}</option>`;
    return `<label class="wb-field"><span>${m(label)}</span>
      <select data-memory-field="${name}">
        ${choice(inherited ? "sessions.memoryInheritOn" : "sessions.memoryInheritOff", "", value === null)}
        ${choice("sessions.memoryEnable", "on", value === true)}
        ${choice("sessions.memoryDisable", "off", value === false)}
       </select></label>`;
  };

  const { policy, source } = settings;
  setMessageHtml(
    body,
    `<form class="wb-form" data-session-memory-form>
    ${field("write", "projects.memoryWrite", source.write, policy.write)}
    ${field("recall", "projects.memoryRecall", source.recall, policy.recall)}
    ${historyChoice(t)}
    <div class="session-memory-actions"><button type="submit" class="wb-button primary">${m("common.save")}</button></div>
  </form>
  <section class="session-memory-withdraw"><p>${m("sessions.memoryWithdrawHint")}</p>
    <button class="wb-button danger" type="button" data-memory-withdraw>${m("sessions.memoryWithdraw")}</button>
  </section>`,
  );
  const form = body.querySelector<HTMLFormElement>("form")!;
  const save = form.querySelector<HTMLButtonElement>("button")!;
  const revoke = body.querySelector<HTMLButtonElement>("[data-memory-withdraw]")!;
  const selections = [...form.querySelectorAll<HTMLSelectElement>("select")];
  const value = (select: HTMLSelectElement) => (select.value ? select.value === "on" : null);
  const choice = form.querySelector<HTMLElement>("[data-history-choice]")!;
  const updateChoice = () => {
    choice.hidden =
      !policy.model?.enabled || source.paused || !!(source.write ?? policy.write) || value(selections[0]!) !== true;
    if (choice.hidden) selections[2]!.value = "";
  };
  selections[0]!.onchange = updateChoice;
  const disable = (locked: boolean) => {
    save.disabled = revoke.disabled = locked;
    for (const select of selections) select.disabled = locked;
  };
  const submit = async (withdrawing: boolean) => {
    if (save.disabled || signal.aborted) return;
    disable(true);
    status.textContent = t("common.pageLoading");
    try {
      const impact = withdrawing
        ? await request<MemoryRemovalImpact>(url + "/memory-removal-impact", "GET", undefined, signal)
        : undefined;
      if (signal.aborted) return;
      if (
        impact &&
        !(await confirmAction({
          title: "sessions.memoryWithdraw",
          message: "sessions.memoryWithdrawHint",
          detailMessage: "sessions.memoryWithdrawImpact",
          detailValues: {
            stops: impact.stops,
            retains: impact.retains,
            recovers: impact.recovers,
            pauses: impact.pauses,
          },
          confirmText: "sessions.memoryWithdraw",
          cancelText: "common.cancel",
          returnFocus: revoke,
          signal,
        }))
      ) {
        status.textContent = "";
        return;
      }
      if (signal.aborted) return;
      const next = await request<MemorySessionPolicy["source"]>(
        url + "/memory-policy",
        "PATCH",
        {
          revision: source.revision,
          write: withdrawing ? source.write : value(selections[0]!),
          recall: withdrawing ? source.recall : value(selections[1]!),
          revoke: withdrawing,
          ...(withdrawing ? {} : historyRequest(form)),
          ...(impact ? { impactToken: impact.token } : {}),
        },
        signal,
      );
      if (signal.aborted) return;
      source.revision = next.revision;
      source.write = next.write;
      source.recall = next.recall;
      source.generation = next.generation;
      if (withdrawing) {
        selections[0]!.value = next.write === null ? "" : next.write ? "on" : "off";
        selections[1]!.value = next.recall === null ? "" : next.recall ? "on" : "off";
      }
      updateChoice();
      status.textContent = t(withdrawing ? "sessions.memoryWithdrawn" : "projects.memorySaved");
      changed?.();
    } catch (error) {
      showError(error);
      if (!signal.aborted && typeof error === "object" && error && "code" in error && error.code === "conflict") {
        const fresh = await request<MemorySessionPolicy>(url + "/memory-policy", "GET", undefined, signal).catch(
          () => null,
        );
        if (!fresh || signal.aborted) return;
        Object.assign(source, fresh.source);
        updateChoice();
        status.textContent = t("sessions.memoryImpactChanged");
      }
    } finally {
      disable(false);
      if (withdrawing && !signal.aborted) revoke.focus({ preventScroll: true });
    }
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    void submit(false);
  };
  revoke.onclick = () => void submit(true);
}
