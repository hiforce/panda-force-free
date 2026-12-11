import type { MessageId, MessageParameters } from "../../shared/i18n/messages.js";
import type {
  PreparationSnapshot,
  PreparationStep,
  PreparationStepStatus,
  WorkspacePreparation,
} from "../contracts/platform.js";
import { isTransportSwitch } from "../../shared/errors.js";
import { findElement, requireElement } from "../core/dom.js";
import { getBrowserI18n, setOpaqueText } from "../i18n/index.js";

const STEPS = [
  ["interface", "common.preparingTheInterface"],
  ["connection", "common.connectingToYourWorkspace"],
  ["configuration", "common.loadingWorkspaceSettings"],
  ["projects", "common.loadingProjects"],
  ["sessions", "common.loadingRecentSessions"],
  ["models", "common.loadingAvailableModels"],
  ["permissions", "common.loadingPermissions"],
] as const satisfies readonly (readonly [PreparationStep, MessageId])[];

type PreparationTranslate = <K extends MessageId>(
  id: K,
  ...values: keyof MessageParameters[K] extends never ? [values?: MessageParameters[K]] : [values: MessageParameters[K]]
) => string;

interface PreparationOptions {
  root?: Document;
  translate?: PreparationTranslate;
  now?: () => number;
  slowAfterMs?: number;
  timeoutMs?: number;
  onReload?: () => void;
}
type StepState = {
  label: (typeof STEPS)[number][1];
  status: PreparationStepStatus;
  version: number;
};
type PreparationController = WorkspacePreparation & { snapshot(): PreparationSnapshot };
type PreparationRow = { row: HTMLLIElement; mark: HTMLSpanElement; label: HTMLSpanElement };

export function createWorkspacePreparation({
  root = globalThis.document,
  translate = (id, ...values) => getBrowserI18n().t(id, ...values),
  now = () => Date.now(),
  slowAfterMs = 5000,
  timeoutMs = 45000,
  onReload = () => globalThis.location.reload(),
}: PreparationOptions = {}): PreparationController {
  const panel = findElement("#workspacePreparation", root);
  const steps = new Map<PreparationStep, StepState>(
    STEPS.map(([id, label]) => [id, { label, status: "waiting", version: 0 }]),
  );
  const interfaceStep = (() => {
    const step = steps.get("interface");
    if (!step) throw new Error("Workspace preparation requires the interface step");
    return step;
  })();
  let started = false,
    finished = false,
    dismissed = false,
    startedAt = 0,
    timer: ReturnType<typeof setInterval> | undefined,
    hideTimer: ReturnType<typeof setTimeout> | undefined;
  const rows = new Map<PreparationStep, PreparationRow>();
  const listeners = new Set<(snapshot: PreparationSnapshot) => void>();
  const retries = new Map<PreparationStep, () => unknown>();
  const snapshot = (): PreparationSnapshot => ({
    finished,
    dismissed,
    steps: [...steps].map(([id, step]) => ({ id, label: step.label, status: step.status })),
  });
  if (panel) {
    const list = requireElement(".workspace-preparation-steps", panel);
    for (const [id] of steps) {
      const row = root.createElement("li"),
        mark = root.createElement("span"),
        label = root.createElement("span");
      row.dataset.step = id;
      mark.className = "preparation-step-mark";
      mark.setAttribute("aria-hidden", "true");
      label.className = "preparation-step-label";
      row.append(mark, label);
      list.append(row);
      rows.set(id, { row, mark, label });
    }
    requireElement("#workspacePreparationReload", panel).onclick = onReload;
    const retry = findElement("#workspacePreparationRetry", panel);
    if (retry) retry.onclick = () => api.retry();
    requireElement("#workspacePreparationContinue", panel).onclick = () => {
      if (interfaceStep.status === "ready") {
        dismissed = true;
        render();
      }
    };
  }
  function syncShell(blocked: boolean) {
    root.body?.classList.toggle("workspace-booting", blocked);
    const app = findElement("#app", root);
    if (app) {
      app.inert = blocked;
      if (blocked) app.setAttribute("aria-hidden", "true");
      else app.removeAttribute("aria-hidden");
    }
  }
  function render() {
    if (!panel || !started) return;
    for (const listener of listeners) listener(snapshot());
    syncShell(!dismissed);
    if (dismissed) {
      const returnFocus = panel.contains(root.activeElement);
      panel.hidden = true;
      if (returnFocus) findElement("#prompt", root)?.focus({ preventScroll: true });
      return;
    }
    const ready = [...steps.values()].filter((step) => step.status === "ready").length;
    const failed = [...steps.values()].some((step) => step.status === "error");
    const slow = now() - startedAt >= slowAfterMs;
    panel.hidden = dismissed;
    panel.dataset.status = finished ? "ready" : failed ? "error" : "loading";
    panel.setAttribute("aria-busy", String(!finished));
    setOpaqueText(
      findElement("#workspacePreparationTitle", panel),
      translate(finished ? "common.yourWorkspaceIsReady" : "common.preparingYourWorkspace"),
    );
    const message = translate(
      finished
        ? "common.everythingIsReadyYouCanGetStarted"
        : failed
          ? "common.someInformationCouldNotBeLoadedReloadToTryAgain"
          : slow
            ? "common.stillLoadingYourWorkspaceIsTakingALittleLongerTo"
            : "common.gettingYourProjectsSessionsAndToolsReady",
    );
    const messageElement = requireElement("#workspacePreparationMessage", panel);
    if (messageElement.textContent !== message) setOpaqueText(messageElement, message);
    const progress = requireElement("#workspacePreparationProgress", panel);
    progress.max = steps.size;
    progress.value = ready;
    const count = translate("common.completedOfTotalStepsReady", {
      completed: String(ready),
      total: String(steps.size),
    });
    progress.setAttribute("aria-valuetext", count);
    setOpaqueText(findElement("#workspacePreparationCount", panel), count);
    setOpaqueText(
      findElement("#workspacePreparationElapsed", panel),
      translate("common.elapsedSecondss", {
        seconds: String(Math.floor((now() - startedAt) / 1000)),
      }),
    );
    requireElement("#workspacePreparationElapsed", panel).hidden = !slow;
    const reload = requireElement("#workspacePreparationReload", panel);
    reload.hidden = !failed && !slow;
    setOpaqueText(reload, translate("common.reloadWorkspace"));
    const retry = findElement("#workspacePreparationRetry", panel);
    if (retry) {
      retry.hidden = !failed && !slow;
      setOpaqueText(retry, translate("common.retryRemainingSteps"));
    }
    const proceed = requireElement("#workspacePreparationContinue", panel);
    proceed.disabled = interfaceStep.status !== "ready";
    setOpaqueText(proceed, translate("common.continueToWorkspace"));
    for (const [id, step] of steps) {
      const nodes = rows.get(id);
      if (!nodes) continue;
      const { row, mark, label } = nodes;
      row.dataset.status = step.status;
      setOpaqueText(mark, step.status === "ready" ? "✓" : step.status === "error" ? "!" : "");
      setOpaqueText(label, translate(step.label));
    }
  }
  function settle() {
    if (finished || ![...steps.values()].every((step) => step.status === "ready")) return;
    finished = true;
    clearInterval(timer);
    render();
    hideTimer = setTimeout(() => {
      dismissed = true;
      render();
    }, 400);
  }
  function update(id: PreparationStep, status: PreparationStepStatus) {
    const step = steps.get(id);
    if (!started || finished || !step) return;
    step.status = status;
    render();
    settle();
  }
  const api: PreparationController = {
    begin() {
      if (started) return;
      started = true;
      startedAt = now();
      interfaceStep.status = "loading";
      render();
      panel?.setAttribute("tabindex", "-1");
      panel?.focus({ preventScroll: true });
      timer = setInterval(() => {
        if (now() - startedAt >= timeoutMs) {
          for (const step of steps.values()) if (step.status !== "ready") step.status = "error";
          clearInterval(timer);
        }
        render();
      }, 1000);
    },
    start(id) {
      update(id, "loading");
    },
    complete(id) {
      update(id, "ready");
    },
    fail(id) {
      update(id, "error");
    },
    track(id, pending) {
      const step = steps.get(id);
      if (!started || finished || !step || step.status === "ready") return pending;
      const version = ++step.version;
      update(id, "loading");
      return Promise.resolve(pending).then(
        (value) => {
          if (step.version === version) update(id, value === false ? "error" : "ready");
          return value;
        },
        (error) => {
          if (step.version === version) update(id, isTransportSwitch(error) ? "loading" : "error");
          throw error;
        },
      );
    },
    registerRetry(id, callback) {
      if (steps.has(id)) retries.set(id, callback);
    },
    retry() {
      const pending: Promise<unknown>[] = [];
      for (const [id, step] of steps) {
        const run = retries.get(id);
        if (step.status === "ready" || !run) continue;
        step.status = "loading";
        pending.push(api.track(id, Promise.resolve().then(run)));
      }
      render();
      return Promise.allSettled(pending);
    },
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshot());
      return () => listeners.delete(listener);
    },
    snapshot,
    refresh: render,
    dispose() {
      clearInterval(timer);
      clearTimeout(hideTimer);
    },
  };
  return api;
}

export function getWorkspacePreparation(): PreparationController {
  return (globalThis.__pandaForceWorkspacePreparation ||= createWorkspacePreparation({
    translate: (id, ...values) => globalThis.__pandaForceI18n?.t(id, ...values) ?? id,
  }));
}
