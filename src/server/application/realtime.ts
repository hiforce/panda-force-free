import type { ServerResponse } from "node:http";
import { WebSocket } from "ws";
import { rpcErrorPayload } from "../../shared/bridge-errors.js";
import type { EngineDriver, EngineEnvelope } from "../../shared/engine/contracts.js";
import { isRecord } from "../../shared/records.js";
import { createBrowserEngine } from "../bridge/browser-engine.js";
import { createBrowserWire } from "../bridge/browser-wire.js";
import { createEngineNotifications } from "../bridge/engine-notifications.js";
import type { JournalEvent } from "../cluster/contracts.js";
import { createAccountIdentityLoader, resolveAccountIdentity } from "../misc/profile.js";
import type { RuntimeServices } from "./runtime-services.js";

/** Transport state is shared by the browser routes, upgrades, and engine event bridge. */
export function createRealtimeDelivery({
  directoryPolicy,
  cluster,
}: Pick<RuntimeServices, "directoryPolicy" | "cluster">) {
  const browserWire = createBrowserWire();
  const clients = new Set<WebSocket>();
  const sseClients = new Set<ServerResponse>();
  const pendingEngineRequests = new Map<number | string, EngineEnvelope>();

  const deliverVisible = directoryPolicy.deliveryQueue();
  function broadcast(data: object) {
    deliverVisible(data, () => publish(data));
  }
  function publish(data: object) {
    const visible = directoryPolicy.event(data);
    if (!visible) return;
    if (cluster) cluster.publish(visible, deliver);
    else deliver(visible);
  }
  function deliver(data: object, event?: JournalEvent) {
    for (const client of clients)
      if (client.readyState === WebSocket.OPEN) client.send(browserWire.stringify(client, data));
    for (const client of sseClients)
      if (!client.writableEnded)
        client.write(
          `${event ? "id: " + event.fence + ":" + event.sequence + "\n" : ""}data: ${browserWire.stringify(client, data)}\n\n`,
        );
  }

  return { browserWire, clients, sseClients, pendingEngineRequests, broadcast };
}

interface RealtimeDispatchOptions {
  browser: Parameters<typeof createBrowserEngine>[0];
  cluster: RuntimeServices["cluster"];
  engineDriver: Pick<EngineDriver, "validateResponse">;
}

export function createRealtimeDispatch({ browser, cluster, engineDriver }: RealtimeDispatchOptions) {
  const localBrowserMessage = createBrowserEngine(browser);
  const { pendingEngineRequests } = browser;
  function validateBrowserResponse(message: unknown) {
    if (
      !isRecord(message) ||
      !["engine/response", "engine/error", "codex/response", "codex/error"].includes(String(message.type))
    )
      return;
    if (
      (typeof message.requestId === "string" || typeof message.requestId === "number") &&
      pendingEngineRequests.has(message.requestId)
    )
      engineDriver.validateResponse(message.requestId, message.result, message.error);
  }
  const dispatchBrowserMessage = (message: unknown, receiptScope: string) =>
    cluster
      ? cluster.dispatch(message, (input) => localBrowserMessage(input, receiptScope), validateBrowserResponse)
      : localBrowserMessage(message, receiptScope);

  async function handleClient(client: WebSocket, message: unknown, receiptScope: string) {
    try {
      client.send(JSON.stringify(await dispatchBrowserMessage(message, receiptScope)));
    } catch (error) {
      client.send(JSON.stringify(rpcErrorPayload(isRecord(message) ? message.id : undefined, error)));
    }
  }

  return { dispatchBrowserMessage, handleClient };
}

interface EngineEvents extends Omit<
  Parameters<typeof createEngineNotifications>[0],
  "accountLoader" | "threadHub" | "reviewDiffs"
> {
  threadHub: RuntimeServices["threadHub"];
  reviewDiffs: RuntimeServices["reviewDiffs"];
  directoryPolicy: Pick<RuntimeServices["directoryPolicy"], "envelope" | "deliveryQueue">;
  engineDriver: Pick<EngineDriver, "descriptor" | "subscribe">;
  onNativeNotification(envelope: EngineEnvelope): void;
  onDisconnected(): void;
}

export function subscribeApplicationEngine({
  directoryPolicy,
  engineDriver,
  onNativeNotification,
  onDisconnected,
  ...ports
}: EngineEvents) {
  const { request, broadcast, pendingEngineRequests, reviewDiffs, threadHub } = ports;
  const accountLoader = createAccountIdentityLoader(async (refresh) => {
    const account = await request("account/read", { refreshToken: refresh });
    return resolveAccountIdentity(account);
  });
  const handleEngineMessage = createEngineNotifications({ ...ports, accountLoader });
  const dispatch = directoryPolicy.deliveryQueue();
  engineDriver.subscribe((event) =>
    dispatch("envelope" in event ? event.envelope : null, () => {
      if (event.kind === "notification" || event.kind === "approval") {
        if (directoryPolicy.envelope(event.envelope)) {
          if (event.kind === "notification") onNativeNotification(event.envelope);
          handleEngineMessage(event.envelope);
        }
      } else if (event.kind === "connected") {
        const info = event.info;
        broadcast({ type: "bridge/status", status: "connected", info, engine: engineDriver.descriptor });
      } else {
        accountLoader.invalidate();
        reviewDiffs.clear();
        threadHub.clearHistory();
        pendingEngineRequests.clear();
        threadHub.clearSubscriptions();
        broadcast({ type: "bridge/status", status: "disconnected", code: event.code, signal: event.signal });
        onDisconnected();
      }
    }),
  );
  return accountLoader;
}
