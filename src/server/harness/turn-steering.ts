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

interface SteeringReceipt {
  digest: string;
  status: "pending" | "accepted" | "rejected";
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
  const replay = await metadata.transaction(async (tx) => {
    const receipt = decode<SteeringReceipt>(await tx.get(key));
    if (receipt) {
      if (receipt.digest !== digest) throw new HarnessError("conflict", 409);
      if (receipt.status === "pending") throw new HarnessError("deliveryUncertain", 409);
      if (receipt.status === "rejected") throw new HarnessError("busy", 409);
      return true;
    }
    await validateTurn(tx);
    await save(tx, key, "receipt", owner, { digest, status: "pending" } satisfies SteeringReceipt);
    return false;
  });
  if (replay) return { runId: input.expectedTurnId, replay: true };
  try {
    await send();
    await metadata.transaction(async (tx) => {
      await append(tx);
      await save(tx, key, "receipt", owner, { digest, status: "accepted" } satisfies SteeringReceipt);
    });
  } catch (error) {
    if (error instanceof HarnessPromptError && !error.dispatched) {
      await metadata
        .transaction(async (tx) =>
          save(tx, key, "receipt", owner, { digest, status: "rejected" } satisfies SteeringReceipt),
        )
        .catch(() => {});
      throw error;
    }
    throw new HarnessError("deliveryUncertain", 409);
  }
  return { runId: input.expectedTurnId, replay: false };
}
