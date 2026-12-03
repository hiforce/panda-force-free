import { SettingsPageLifetime } from "../ui/settings-page-lifetime.js";
import type {
  DatabaseOverview,
  DatabaseMigrationPlan,
  DatabaseConnectionTest,
} from "../../shared/database/contracts.js";
import type { Translate, MessageId } from "../../shared/i18n/messages.js";
import { getBrowserI18n } from "../i18n/index.js";
import { databaseRequest, DatabaseRequestError } from "./api.js";
import { bindDatabaseSettings, DatabaseSettingsView, type DatabaseSettingsNotice } from "./view.js";
import {
  DatabaseMigrationOperation,
  databaseOperationPending,
  type DatabaseOperationAction,
} from "./migration-operation.js";

/** Coordinates the settings mount, form, and migration commands. */
export function createDatabaseSettings(t: Translate) {
  const page = new SettingsPageLifetime();
  const migration = new DatabaseMigrationOperation();
  const screen = new DatabaseSettingsView(t);
  let overview: DatabaseOverview | null = null,
    plan: DatabaseMigrationPlan | null = null,
    busy = false,
    poll: ReturnType<typeof setTimeout> | undefined,
    expiry: ReturnType<typeof setTimeout> | undefined,
    overviewRevision = 0,
    operationRevision = 0;
  const get = <T extends HTMLElement>(q: string) => screen.element?.querySelector<T>(q) ?? null;
  const trackOperation = () => {
    const revision = ++operationRevision;
    const { signal } = page;
    return { signal, current: () => revision === operationRevision && !signal.aborted };
  };
  const displayState = () => ({
    busy,
    ready: Boolean(overview?.readiness.ready),
    canStart: migration.canStart(overview, plan),
    operation: migration.status,
    hasReceipt: migration.hasReceipt,
    ownsOperation: migration.ownsOperation,
    canControl: migration.canControl,
    active: migration.active,
  });
  const notice = (value: DatabaseSettingsNotice) => screen.setNotice(value);
  const controls = () => screen.updateControls(displayState());
  const renderOperation = () => screen.showOperation(displayState());
  function schedulePlanExpiry() {
    clearTimeout(expiry);
    if (plan)
      expiry = page.timeout(
        () => {
          notice({ message: "database.migrationPlanExpired" });
          controls();
        },
        Math.max(0, Math.min(2147483647, plan.expiresAt - Date.now())),
      );
  }
  function renderPlan() {
    if (screen.showPlan(plan, displayState())) schedulePlanExpiry();
  }
  function render() {
    if (screen.render(overview, plan, displayState())) schedulePlanExpiry();
  }
  function schedule(work: () => Promise<void>, delay = 2000) {
    clearTimeout(poll);
    if (screen.element) poll = page.timeout(() => void work(), delay);
  }
  function error(value: unknown) {
    const code = value instanceof DatabaseRequestError ? value.code : "databaseUnavailable";
    if (code === "administratorRequired" && overview) {
      overview.administrator = false;
      screen.forgetPassword();
      render();
    }
    notice({ code });
  }
  async function recover() {
    if (busy || !migration.hasReceipt) return;
    clearTimeout(poll);
    const scope = trackOperation();
    const result = await migration.recover(scope);
    if (!result || !scope.current()) return;
    operationRevision++;
    if (result.kind === "observed") {
      notice(null);
      renderOperation();
      if (databaseOperationPending(result.operation)) schedule(recover);
      else if (result.operation.status === "complete") void refresh(false);
    } else if (result.kind === "denied") {
      error(result.error);
      controls();
    } else {
      notice({ message: result.kind === "missing" ? "database.noReceipt" : "database.unknown" });
      schedule(recover, 4000);
    }
  }
  async function refresh(recoverSaved = true) {
    if (!screen.element || busy) return;
    const revision = ++overviewRevision;
    const { signal } = page;
    const current = () => revision === overviewRevision && !signal.aborted;
    // A failed overview must leave the existing receipt poll free to recover.
    const observedOperation = operationRevision;
    try {
      const result = await databaseRequest<DatabaseOverview>("", "GET", undefined, signal);
      if (!current()) return;
      rememberOverview(result);
      const ownsOperation = observedOperation === operationRevision;
      if (ownsOperation) {
        operationRevision++;
        migration.mergeOverview(result);
      }
      render();
      if (!ownsOperation) return;
      if (recoverSaved && migration.hasReceipt) await recover();
      else if (databaseOperationPending(migration.status)) schedule(() => refresh(false));
    } catch (value) {
      if (current()) error(value);
    }
  }
  function rememberOverview(result: DatabaseOverview) {
    overview = result;
    if (!result.administrator) screen.forgetPassword();
  }
  async function run(id: MessageId, work: (scope: ReturnType<typeof trackOperation>) => Promise<void>) {
    if (!screen.element || busy) return;
    busy = true;
    const scope = trackOperation();
    notice({ message: id });
    controls();
    try {
      await work(scope);
    } catch (value) {
      if (scope.current()) error(value);
    } finally {
      if (scope.current()) {
        busy = false;
        controls();
      }
    }
  }
  async function submitConnection(action: "test" | "plan") {
    const input = screen.connectionInput();
    await run(action === "test" ? "database.testing" : "database.planning", async (scope) => {
      if (action === "test") {
        const result = await databaseRequest<DatabaseConnectionTest>("/test", "POST", input, scope.signal);
        if (!scope.current()) return;
        if (result.ok) notice({ message: "database.testPassed" });
        else notice({ issues: result.issues.length ? result.issues : [{ code: "connectionFailed" }] });
      } else {
        const result = await databaseRequest<DatabaseMigrationPlan>("/plan", "POST", input, scope.signal);
        if (!scope.current()) return;
        plan = result;
        notice(null);
        renderPlan();
        get<HTMLElement>("#database-plan-title")?.focus({ preventScroll: true });
        get("[data-database-plan]")?.scrollIntoView({ block: "nearest" });
      }
    });
  }
  async function migrate() {
    if (!migration.canStart(overview, plan)) return;
    const accepted = plan;
    await run("database.starting", async (scope) => {
      const result = await migration.start(accepted.id, scope, () => {
        renderOperation();
        get<HTMLElement>("[data-database-operation-title]")?.focus({ preventScroll: true });
        get("[data-database-operation]")?.scrollIntoView({ block: "nearest" });
      });
      if (!result || !scope.current()) return;
      switch (result.kind) {
        case "accepted":
          plan = null;
          notice(null);
          renderPlan();
          renderOperation();
          get<HTMLElement>("[data-database-operation-title]")?.focus({ preventScroll: true });
          schedule(recover, 1000);
          break;
        case "recovered":
          overviewRevision++;
          rememberOverview(result.overview);
          if (result.overview.administrator) renderOperation();
          else render();
          break;
        case "rejected":
          overviewRevision++;
          rememberOverview(result.overview);
          plan = null;
          render();
          error(result.error);
          break;
        case "storage-unavailable":
          notice({ message: "database.recoveryUnavailable" });
          break;
        case "unknown":
          notice({ message: "database.unknown" });
          schedule(recover, 0);
          break;
      }
    });
  }
  async function operationAction(action: DatabaseOperationAction) {
    if (!migration.canUpdate(action)) return;
    await run("database.updating", async (scope) => {
      const result = await migration.update(action, scope);
      if (!result || !scope.current()) return;
      if (result.kind === "observed") {
        notice(null);
        renderOperation();
        if (databaseOperationPending(result.operation)) schedule(recover, 1000);
      } else {
        notice({ message: "database.unknown" });
        schedule(recover, 0);
      }
    });
  }
  function hide() {
    page.invalidate();
    clearTimeout(poll);
    clearTimeout(expiry);
    screen.detach();
    busy = false;
  }
  function show(element: HTMLElement) {
    if (screen.element === element) return;
    hide();
    page.renew();
    migration.mount();
    screen.attach(element);
    render();
    bindDatabaseSettings(
      element,
      {
        busy: () => busy,
        submit: (action) => void submitConnection(action),
        change() {
          screen.captureForm();
          if (!plan) return;
          plan = null;
          renderPlan();
        },
        activate: {
          refresh: () => void refresh(),
          recover: () => void (migration.hasReceipt ? recover() : refresh()),
          migrate: () => void migrate(),
          retry: () => void operationAction("retry"),
          cancel: () => void operationAction("cancel"),
          edit() {
            plan = null;
            renderPlan();
            get<HTMLInputElement>('[data-database-field="hostname"]')?.focus();
          },
          done() {
            operationRevision++;
            migration.dismiss();
            renderOperation();
            void refresh(false);
          },
        },
      },
      page.signal,
    );
    void refresh();
  }
  getBrowserI18n().subscribe(render);
  return { show, hide };
}
