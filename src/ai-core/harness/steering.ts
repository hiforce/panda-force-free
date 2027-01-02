export interface SteeringReceipt {
  digest: string;
  status: "pending" | "accepted" | "rejected";
}
export type SteeringConflict = "conflict" | "deliveryUncertain" | "busy";

/** Each transaction locks one request within an authorized conversation.
 * A send without a durable acknowledgement remains pending. Never automatically resend it.
 */
export async function deliverSteering<T>(
  digest: string,
  port: {
    transaction<R>(work: (tx: T) => Promise<R>): Promise<R>;
    read(tx: T): Promise<SteeringReceipt | null | undefined>;
    write(tx: T, receipt: SteeringReceipt): Promise<void>;
    validate(tx: T): Promise<void>;
    send(): Promise<void>;
    append(tx: T): Promise<void>;
    undispatched(error: unknown): boolean;
    conflict(reason: SteeringConflict): Error;
  },
): Promise<{ replay: boolean }> {
  const replay = await port.transaction(async (tx) => {
    const receipt = await port.read(tx);
    if (receipt) {
      if (receipt.digest !== digest) throw port.conflict("conflict");
      if (receipt.status === "pending") throw port.conflict("deliveryUncertain");
      if (receipt.status === "rejected") throw port.conflict("busy");
      return true;
    }
    await port.validate(tx);
    await port.write(tx, { digest, status: "pending" });
    return false;
  });
  if (replay) return { replay: true };
  let acknowledged = false;
  try {
    await port.send();
    acknowledged = true;
    await port.transaction(async (tx) => {
      await port.append(tx);
      await port.write(tx, { digest, status: "accepted" });
    });
  } catch (error) {
    if (!acknowledged && port.undispatched(error)) {
      await port.transaction((tx) => port.write(tx, { digest, status: "rejected" })).catch(() => {});
      throw error;
    }
    throw port.conflict("deliveryUncertain");
  }
  return { replay: false };
}
