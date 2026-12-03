import { BROWSER_STEERING_RECEIPT } from "../../shared/browser-rpc-compat.js";
import { BRIDGE_NOT_DISPATCHED, CLUSTER_DELIVERY_UNCERTAIN, nativeConnectionLost } from "../../shared/bridge-errors.js";
import { errorCode, isTransportSwitch } from "../../shared/errors.js";
import { isRecord } from "../../shared/records.js";
import type { createHttpBridge } from "./http-bridge.js";

function mayHaveLostReceipt(error: unknown) {
  const code = errorCode(error);
  if (code === BRIDGE_NOT_DISPATCHED) return false;
  return (
    isTransportSwitch(error) ||
    nativeConnectionLost(code) ||
    code === "bridge_timeout" ||
    code === CLUSTER_DELIVERY_UNCERTAIN ||
    code === "bridge_network_error" ||
    (isRecord(error) && error.deliveryUncertain === true)
  );
}

/** A read-only acknowledgement lookup works even while the event stream is reconnecting. */
export async function recoverSteeringReceipt(
  post: ReturnType<typeof createHttpBridge>["postBridge"],
  id: number,
  operationId: string,
  params: Record<string, unknown>,
  error: unknown,
) {
  const { threadId, expectedTurnId } = params;
  if (typeof threadId !== "string" || typeof expectedTurnId !== "string" || !mayHaveLostReceipt(error)) throw error;
  for (const delay of [0, 300, 900]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const reply: unknown = await post(
      "/api/rpc",
      { id, method: BROWSER_STEERING_RECEIPT, params: { threadId, expectedTurnId, steeringOperationId: operationId } },
      AbortSignal.timeout(1000),
    ).catch(() => null);
    if (
      isRecord(reply) &&
      reply.id === id &&
      reply.type === "rpc/result" &&
      isRecord(reply.result) &&
      reply.result.turnId === expectedTurnId
    )
      return { turnId: expectedTurnId };
  }
  throw error;
}
