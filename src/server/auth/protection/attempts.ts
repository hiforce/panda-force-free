import { createHmac, randomBytes } from "node:crypto";
import type { RecordStore, RecordTransaction } from "../../storage-records/contracts.js";

const duration = 300000,
  kind = "auth-attempt";
const random = () => randomBytes(32).toString("base64url");
async function pepper(tx: RecordTransaction, now: number) {
  const id = "auth-rate-key",
    saved = await tx.get(id);
  if (saved) return saved.data;
  const data = random();
  await tx.put({ id, owner: "installation", kind: id, data, updatedAt: now, revision: 1 }, null);
  return data;
}
/** Reserve before password hashing. Global and address budgets survive unrelated successful sign-ins. */
export async function reserveAttempt(
  store: RecordStore,
  user: string,
  address: string,
  device: string,
  now: number,
  scope = "login",
) {
  return store.transaction(async (tx) => {
    const secret = await pepper(tx, now);
    const key = (...parts: string[]) =>
      kind + ":" + createHmac("sha256", secret).update(JSON.stringify(parts)).digest("hex");
    const account = key("user", user),
      pair = key("pair", user, address);
    const buckets: [string, number][] = [
      [key("all"), 400],
      [key(scope, "ip", address), 20],
      [account, 20],
      [pair, 20],
    ];
    if (device) buckets.push([key("device", device), 20]);
    const rows: import("../../storage-records/contracts.js").StoredRecord[] = [];
    for (const [id, max] of buckets) {
      const row = await tx.get(id);
      const window = row && row.updatedAt > now - duration ? row.updatedAt : now;
      const count = row && row.updatedAt > now - duration ? Number(row.data) : 0;
      if (count >= max) return null;
      rows.push({
        id,
        owner: "installation",
        kind,
        data: String(count + 1),
        updatedAt: window,
        revision: (row?.revision ?? 0) + 1,
      });
    }
    for (const row of rows) await tx.put(row, row.revision - 1 || null);
    for (const row of await tx.list(kind, "installation", {
      limit: 6,
      updatedThrough: now - duration,
      oldestFirst: true,
    }))
      await tx.remove(row.id, row.revision);
    const bucket = rows.find((x) => x.id === account)!;
    return { pair, account, count: Number(bucket.data), window: bucket.updatedAt };
  });
}
export type Attempt = NonNullable<Awaited<ReturnType<typeof reserveAttempt>>>;
export async function clearAttempt(tx: RecordTransaction, attempt: Attempt) {
  for (const key of [attempt.account, attempt.pair]) {
    const row = await tx.get(key);
    if (row && row.updatedAt <= attempt.window) await tx.remove(key, row.revision);
  }
}
