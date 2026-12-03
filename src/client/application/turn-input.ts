import { NO_ACTIVE_TURN, THREAD_NOT_FOUND, bridgeErrorCode } from "../../shared/bridge-errors.js";
import type { NativeInput } from "../../shared/data-contracts.js";
import type { PermissionPolicy, SessionSummary } from "../../shared/engine/types.js";

type Destination = Pick<SessionSummary, "id" | "canAcceptDirectInput">;

export interface TurnInputReceipt {
  turn?: { id: string };
  turnId?: string;
}

interface NativeSteer<T extends Destination> {
  rpc(method: "turn/steer" | "turn/start", params: Record<string, unknown>): Promise<TurnInputReceipt | undefined>;
  resume(thread: T): Promise<unknown>;
  thread: T;
  turnId: string;
  input: readonly NativeInput[];
  clientUserMessageId?: string;
  startOptions: Partial<PermissionPolicy> & { model: string; cwd: string; effort?: string };
  onDispatch(dispatched: boolean): void;
  onNoActiveTurn(): void;
}

// Only definitive native rejections permit retrying or starting a fresh turn.
// A transport timeout may have committed the mutation and must propagate.
export async function steerOrStart<T extends Destination>({
  rpc,
  resume,
  thread,
  turnId,
  input,
  clientUserMessageId,
  startOptions,
  onDispatch,
  onNoActiveTurn,
}: NativeSteer<T>) {
  const prepared = thread.canAcceptDirectInput !== true;
  const steer = () => {
    onDispatch(true);
    return rpc("turn/steer", {
      threadId: thread.id,
      ...(prepared ? { pandaPrepareInput: true } : {}),
      expectedTurnId: turnId,
      input,
      ...(clientUserMessageId ? { clientUserMessageId } : {}),
    });
  };
  try {
    try {
      return await steer();
    } catch (error) {
      if (prepared || bridgeErrorCode(error) !== THREAD_NOT_FOUND) throw error;
      onDispatch(false);
      await resume(thread);
      return await steer();
    }
  } catch (error) {
    if (bridgeErrorCode(error) !== NO_ACTIVE_TURN) throw error;
    onNoActiveTurn();
    return rpc("turn/start", {
      threadId: thread.id,
      ...(prepared ? { pandaPrepareInput: true } : {}),
      input,
      ...(clientUserMessageId ? { clientUserMessageId } : {}),
      ...startOptions,
    });
  }
}
