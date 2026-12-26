import { createBridgeError } from "../../shared/bridge-errors.js";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { isRecord } from "../../shared/records.js";
import { projectVisibilityState } from "../../shared/project-visibility.js";
import type { ConnectionPort } from "../contracts/runtime-ports.js";
import type { FeatureOptions } from "./ports.js";

type ConnectionOptions = FeatureOptions<
  "viewUpdates" | "mutations" | "state" | "workspacePreparation",
  | "transport"
  | "startup"
  | "synchronization"
  | "sidebar"
  | "notifications"
  | "approvals"
  | "projects"
  | "usage"
  | "history",
  "connection"
>;

function createConnectionLifecycle({
  transportPort,
  viewUpdates,
  mutations,
  state,
  workspacePreparation,
  startupPort,
  synchronizationPort,
  approvalsPort,
  usagePort,
  historyPort,
}: Pick<
  ConnectionOptions,
  | "transportPort"
  | "viewUpdates"
  | "mutations"
  | "state"
  | "workspacePreparation"
  | "startupPort"
  | "synchronizationPort"
  | "approvalsPort"
  | "usagePort"
  | "historyPort"
>) {
  function status(value: unknown) {
    if (value === "connected") {
      workspacePreparation.complete("connection");
      const shouldLoad = !state.connected;
      mutations.set("connected", true);
      transportPort.resetReconnectBackoff();
      transportPort.clearTransportReconnectTimer();
      setStatus();
      if (shouldLoad) {
        startupPort.loadInitial();
      } else {
        synchronizationPort.refreshThreadList();
        synchronizationPort.scheduleActiveThreadSync(0);
      }
    } else {
      startupPort.invalidateInitialLoad();
      if (value === "disconnected") {
        approvalsPort.clearApprovals({ removeCards: true });
      }
      mutations.set("connected", false);
      workspacePreparation.start("connection");
      usagePort.showUsageDisconnected();
      setStatus();
    }
  }
  function resync() {
    approvalsPort.clearApprovals({ removeCards: true });
    void approvalsPort.refreshPendingApprovals();
    void historyPort.resyncActiveConversation();
  }
  function setStatus() {
    viewUpdates.request("workbench");
  }
  function onDisrupted() {
    workspacePreparation.start("connection");
    startupPort.invalidateInitialLoad();
    synchronizationPort.scheduleThreadListRefresh(0);
    synchronizationPort.scheduleActiveThreadSync(0);
  }
  return { status, resync, setStatus, onDisrupted };
}

// Dispatch validated envelopes independently of connection recovery.
export function assembleConnection(options: ConnectionOptions): ConnectionPort {
  const { state, mutations, sidebarPort, notificationsPort, approvalsPort, projectsPort } = options;
  const lifecycle = createConnectionLifecycle(options);
  function applyVisibility(value: unknown) {
    try {
      sidebarPort.applyProjectVisibility(projectVisibilityState(value, { allowExtensions: true }));
    } catch (error) {
      reportDiagnostic("transport.project-visibility", error);
    }
  }
  function handle(message: unknown) {
    if (!isRecord(message)) return;
    if (message.type === "bridge/resync") {
      lifecycle.resync();
      return;
    }
    if (message.type === "project-catalog/changed") {
      projectsPort.businessProjects.apply(message);
      return;
    }
    if (message.type === "projects/visibility") {
      applyVisibility(message);
      return;
    }
    if (message.type === "bridge/status") {
      lifecycle.status(message.status);
      return;
    }
    if (message.type === "rpc/result" || message.type === "rpc/error" || message.type === "ack") {
      if (message.projectVisibility) applyVisibility(message.projectVisibility);
      if (typeof message.id !== "number" && typeof message.id !== "string") return;
      const p = state.pending.get(message.id);
      if (!p) return;
      mutations.collection("pending").delete(message.id);
      message.type === "rpc/error"
        ? p.reject(createBridgeError(message.error, typeof message.code === "string" ? message.code : undefined))
        : p.resolve(message.result);
      return;
    }
    const { type, payload } = message;
    if (!isRecord(payload) || typeof payload.method !== "string") return;
    const params = isRecord(payload.params) ? payload.params : {};
    if (type === "engine/notification" || type === "codex/notification") {
      notificationsPort.onNotification(payload.method, params);
    } else if (
      (type === "engine/request" || type === "codex/request") &&
      (typeof payload.id === "string" || typeof payload.id === "number")
    ) {
      void approvalsPort.onServerRequest({
        ...payload,
        id: payload.id,
        method: payload.method,
        params,
        originalMethod: typeof payload.originalMethod === "string" ? payload.originalMethod : undefined,
      });
    }
  }
  return { handle, setStatus: lifecycle.setStatus, onDisrupted: lifecycle.onDisrupted };
}
