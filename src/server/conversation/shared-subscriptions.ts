import { createBridgeError } from "../../shared/bridge-errors.js";
import type { RpcRequest } from "../../shared/rpc-types.js";
import { threadFromResult } from "../protocol/native.js";

type SubscriptionOutcome = "subscribed" | "unloaded" | "superseded";

/** A loaded thread and this connection's subscription to it have separate lifetimes. */
export function createSharedThreadSubscriptions(request: RpcRequest, enabled: boolean) {
  const subscriptions = new Map<string, Promise<SubscriptionOutcome>>();
  let connection = 0;
  const dropSubscription = (id: string) => {
    subscriptions.delete(id);
  };

  function rejoin(threadId: string, confirmLoaded?: () => Promise<boolean>) {
    const subscription: Promise<SubscriptionOutcome> = Promise.resolve()
      .then(async (): Promise<SubscriptionOutcome> => {
        const loaded = confirmLoaded ? await confirmLoaded() : true;
        if (subscriptions.get(threadId) !== subscription) return "superseded";
        if (!loaded) {
          dropSubscription(threadId);
          return "unloaded";
        }
        // Rejoin a native live thread without asking for its journal or changing policy.
        const result = await request("thread/resume", { threadId, excludeTurns: true });
        if (threadFromResult(result)?.id !== threadId)
          throw new Error("Shared thread preparation returned the wrong thread");
        return "subscribed";
      })
      .catch((error: unknown) => {
        if (subscriptions.get(threadId) === subscription) dropSubscription(threadId);
        throw error;
      });
    subscriptions.set(threadId, subscription);
    return subscription;
  }

  return {
    async subscribeSharedThread(threadId: string, confirmLoaded?: () => Promise<boolean>, signal?: AbortSignal) {
      if (!enabled) return;
      const currentConnection = connection;
      let subscription = subscriptions.get(threadId) ?? rejoin(threadId, confirmLoaded);
      let outcome = await subscription;
      signal?.throwIfAborted();
      if (confirmLoaded) return;
      // Input preparation may have obtained fresh loaded evidence during a history check.
      if (outcome === "unloaded" && connection === currentConnection) {
        subscription = subscriptions.get(threadId) ?? rejoin(threadId);
        outcome = await subscription;
      }
      if (outcome !== "subscribed" || subscriptions.get(threadId) !== subscription)
        throw createBridgeError("Codex app-server disconnected", "codex_disconnected");
    },
    markSubscribed(threadId: string) {
      if (enabled) subscriptions.set(threadId, Promise.resolve("subscribed"));
    },
    dropSubscription,
    clearSubscriptions() {
      connection++;
      subscriptions.clear();
    },
  };
}
