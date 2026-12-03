import { BROWSER_STEERING_RECEIPT } from "../../shared/browser-rpc-compat.js";
import { isRecord } from "../../shared/records.js";
import type { createBrowserDispatch, DispatchContext } from "./browser-dispatch.js";

const receiptLifetimeMs = 5 * 60_000;
const receiptLimit = 4096;
const operationPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

function receiptKey({ receiptScope, params }: DispatchContext, operationId: unknown) {
  const { threadId, expectedTurnId } = params;
  if (
    !receiptScope ||
    typeof operationId !== "string" ||
    !operationPattern.test(operationId) ||
    !threadId ||
    threadId.length > 256 ||
    typeof expectedTurnId !== "string" ||
    !expectedTurnId ||
    expectedTurnId.length > 256
  )
    return null;
  return JSON.stringify([receiptScope, threadId, expectedTurnId, operationId]);
}

/** Recover an acknowledged native write after a browser reconnect, without issuing another write. */
export function installSteeringReceipts(
  dispatch: Pick<ReturnType<typeof createBrowserDispatch>, "after" | "handle">,
  now = () => performance.now(),
) {
  const receipts = new Map<string, number>();
  dispatch.after((context) => {
    const { method, params, result, operationId } = context;
    if (method !== "turn/steer" || !isRecord(result) || result.turnId !== params.expectedTurnId) return;
    const key = receiptKey(context, operationId);
    if (!key) return;
    receipts.delete(key);
    receipts.set(key, now() + receiptLifetimeMs);
    if (receipts.size > receiptLimit) receipts.delete(receipts.keys().next().value!);
    context.steeringAcknowledged = true;
  });
  dispatch.handle(BROWSER_STEERING_RECEIPT, (context) => {
    const key = receiptKey(context, context.params.steeringOperationId);
    if (!key) return null;
    const expires = receipts.get(key);
    if (expires === undefined) return null;
    if (expires <= now()) {
      receipts.delete(key);
      return null;
    }
    return { turnId: context.params.expectedTurnId };
  });
}
