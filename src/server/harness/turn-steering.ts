import { deliverSteering, type SteeringReceipt } from "../../ai-core/index.js";
import { createHash } from "node:crypto";
import { HarnessError, HarnessPromptError } from "../../shared/harness/contracts.js";
import type { HarnessMetadata, HarnessMetadataTransaction } from "./ports.js";
import { decode, save } from "./records.js";

export interface HarnessSteeringInput {
  requestId: string;
  clientId?: string;
  expectedTurnId: string;
  text: string;
  attachmentIds?: string[];
}

/** Reserve a delivery once and commit visible history only after the engine acknowledges it. */
export async function deliverHarnessSteering({
  metadata,
  owner,
  conversationId,
  input,
  validateTurn,
  send,
  append,
}: {
  metadata: HarnessMetadata;
  owner: string;
  conversationId: string;
  input: HarnessSteeringInput;
  validateTurn(tx: HarnessMetadataTransaction): Promise<void>;
  send(): Promise<void>;
  append(tx: HarnessMetadataTransaction): Promise<void>;
}) {
  const key = `steer:${conversationId}:${input.requestId}`;
  const digest = createHash("sha256")
    .update(JSON.stringify([input.expectedTurnId, input.clientId, input.text, input.attachmentIds ?? []]))
    .digest("hex");
  const { replay } = await deliverSteering<HarnessMetadataTransaction>(digest, {
    transaction: (work) => metadata.transaction(work),
    read: async (tx) => decode<SteeringReceipt>(await tx.get(key)),
    write: async (tx, receipt) => {
      await save(tx, key, "receipt", owner, receipt);
    },
    validate: validateTurn,
    send,
    append,
    undispatched: (error) => error instanceof HarnessPromptError && !error.dispatched,
    conflict: (reason) => new HarnessError(reason, 409),
  });
  return { runId: input.expectedTurnId, replay };
}
