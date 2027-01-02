import { harnessId } from "../../shared/engine/session-reference.js";
import type { Translate } from "../../shared/i18n/messages.js";
import {
  legacyMemoryPath,
  type MemoryLegacySessionView,
  type MemorySessionSummary,
  type MemorySourcePolicy,
} from "../../shared/project-memory/contracts.js";
import { conversationsPath } from "../harness/api.js";
import type { SessionWorkspaceView } from "../contracts/session-workspace.js";
import { runtimeRequest } from "../runtime-access/request.js";
import { legacyMemoryControls, managedMemoryControls, SessionMemoryControlView } from "./memory-control-view.js";

import { historyRequest } from "./memory-backfill.js";
type MemoryScope = "managed" | "legacy" | "private" | "unbound";
const requestSignal = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(15000)]);

export function sessionMemoryTarget(
  view: SessionWorkspaceView,
  visible: boolean,
): [string | null, MemoryScope?, string?, string?] {
  if (!visible || !view.id || view.contextKind === "creation" || (view.projectReadMessage && !view.memoryPrivate))
    return [null];

  const id = harnessId(view.id);
  const linked = view.project && view.project.id !== "personal";
  const scope = view.memoryPrivate ? "private" : !linked ? "unbound" : id ? "managed" : "legacy";
  return [id ?? view.id, scope, view.status?.state, view.project?.id];
}

/** A run transition during a read or a save calls for one fresh read as soon as the owner is idle. */
class SessionMemoryFlight {
  private reading = false;
  private saving = false;
  private queued = false;
  private saveFailed = false;

  beginRead(retry: boolean) {
    if (retry) this.saveFailed = false;
    if (this.saveFailed) return false;
    if (this.reading || this.saving) {
      this.queued = true;
      return false;
    }
    this.queued = false;
    this.reading = true;
    return true;
  }

  beginSave() {
    if (this.saving) return false;
    this.saving = true;
    return true;
  }

  finishRead() {
    this.reading = false;
    return this.queued && !this.saving;
  }

  finishSave(saved: boolean) {
    this.saving = false;
    this.saveFailed = !saved;
    this.queued = saved;
    return saved && !this.reading;
  }

  get acceptsRead() {
    return !this.saving && !this.queued && !this.saveFailed;
  }
}

type MemoryVisit = {
  kind: "legacy" | "managed";
  path: string;
  life: AbortController;
  flight: SessionMemoryFlight;
};

export function createSessionMemoryControl(host: HTMLElement, t: Translate) {
  const request = runtimeRequest(t);
  const control = new SessionMemoryControlView(host, t);
  let id: string | null = null;
  let project: string | undefined;
  let scope: MemoryScope | undefined;
  let runStatus = "";
  let visit: MemoryVisit | undefined;
  let polling: number | undefined;

  function stopPolling() {
    window.clearTimeout(polling);
    polling = undefined;
  }

  function bindSave(owner: MemoryVisit, button: HTMLButtonElement, change: () => Promise<void>) {
    button.onclick = async () => {
      if (owner.life.signal.aborted || !owner.flight.beginSave()) return;
      stopPolling();
      host.querySelector<HTMLSelectElement>("[data-history-choice] select")!.disabled = true;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      let saved = false;
      try {
        await change();
        saved = true;
      } catch (error) {
        if (!owner.life.signal.aborted) control.error(error, () => void refresh(true));
      } finally {
        if (!owner.life.signal.aborted && owner.flight.finishSave(saved)) void refresh();
      }
    };
  }

  function renderLegacy(owner: MemoryVisit, value: MemoryLegacySessionView) {
    control.render(legacyMemoryControls(value));
    if (!value.canSave) return;
    const { automatic } = value;
    control.history(
      !automatic.enabled && !automatic.paused && automatic.revision === 0 && automatic.organizerEnabled,
      true,
      automatic.paused ? null : automatic.task,
    );
    stopPolling();
    if (automatic.task?.state === "queued" || automatic.task?.state === "running")
      polling = window.setTimeout(() => {
        if (!owner.life.signal.aborted) void refresh();
      }, 2000);
    const signal = owner.life.signal;
    bindSave(owner, control.main, async () => {
      const choice = historyRequest(host);
      const next = await request<MemoryLegacySessionView>(
        owner.path,
        "PATCH",
        {
          revision: automatic.revision,
          enabled: !automatic.enabled || automatic.paused,
          ...(choice.backfillDays ? { ...choice, projectId: project } : {}),
        },
        choice.backfillDays ? AbortSignal.any([signal, AbortSignal.timeout(105000)]) : requestSignal(signal),
      );
      if (!signal.aborted) renderLegacy(owner, next);
    });
  }

  function renderManaged(owner: MemoryVisit, value: MemorySessionSummary) {
    const { policy, source, backfill } = value;
    const write = source.write ?? policy.write;
    const pending = backfill.task?.state === "queued" || backfill.task?.state === "running";
    const enabling = !source.paused && !write;
    const signal = owner.life.signal;
    control.render(managedMemoryControls(value, write, pending));
    control.history(enabling && !!value.policy.model?.enabled, false, write && !source.paused ? backfill.task : null);
    bindSave(owner, enabling ? control.main : control.secondary, async () => {
      const next = await request<MemorySourcePolicy>(
        owner.path + "/memory-policy",
        "PATCH",
        {
          revision: source.revision,
          ...(enabling ? { write: true, ...historyRequest(host) } : { paused: !source.paused }),
        },
        requestSignal(signal),
      );
      if (!signal.aborted) renderManaged(owner, { ...value, source: next });
    });
    stopPolling();
    if (!source.paused && pending)
      polling = window.setTimeout(() => {
        if (!signal.aborted) void refresh();
      }, 2000);
  }

  async function refresh(retry = false) {
    const owner = visit;
    if (!owner || !owner.flight.beginRead(retry)) return;
    stopPolling();
    const signal = owner.life.signal;
    const current = () => !signal.aborted && owner.flight.acceptsRead;
    try {
      if (owner.kind === "legacy") {
        const value = await request<MemoryLegacySessionView>(owner.path, "GET", undefined, requestSignal(signal));
        if (current()) renderLegacy(owner, value);
      } else {
        const value = await request<MemorySessionSummary>(
          owner.path + "/memory-summary",
          "GET",
          undefined,
          requestSignal(signal),
        );
        if (current()) renderManaged(owner, value);
      }
    } catch (error) {
      if (current()) control.error(error, () => void refresh(true));
    } finally {
      if (!signal.aborted && owner.flight.finishRead()) void refresh();
    }
  }

  function update(nextId: string | null, nextScope?: MemoryScope, nextRun = "", nextProject?: string) {
    if (id === nextId && scope === nextScope && project === nextProject) {
      const transitioned = runStatus !== nextRun;
      runStatus = nextRun;
      if (transitioned) void refresh();
      return;
    }
    id = nextId;
    scope = nextScope;
    project = nextProject;
    runStatus = nextRun;
    visit?.life.abort();
    visit = undefined;
    stopPolling();
    control.setVisible(Boolean(id));
    if (!id) return;
    if (scope === "private") {
      control.render({ label: "sessions.memoryModePrivate", description: "sessions.memoryPrivateHint" });
    } else if (scope === "unbound") {
      control.render({
        label: "sessions.memoryInspectorUnbound",
        description: "sessions.memoryInspectorUnboundHint",
        main: { label: "projects.linkSessionToProject", icon: "link", action: "project" },
      });
    } else if (scope === "legacy" || scope === "managed") {
      control.render({ label: "common.pageLoading" });
      visit = {
        kind: scope,
        path: (scope === "legacy" ? legacyMemoryPath : conversationsPath + "/") + encodeURIComponent(id),
        life: new AbortController(),
        flight: new SessionMemoryFlight(),
      };
      void refresh();
    }
  }

  return { update, refresh };
}
