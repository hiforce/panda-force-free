import type { SpendAlert } from "../../../shared/spending.js";
import type { RecordStore } from "../../storage-records/contracts.js";
import { parse, write } from "./buckets.js";
interface Notice extends SpendAlert {
  attempts?: number;
  locale?: string;
}
type Deliver = (id: string, message: Notice) => Promise<void>;
const day = 86400000;
export async function maintain(store: RecordStore, now: number, send?: Deliver) {
  const work = await store.transaction(async (tx) => {
    for (const [kind, days] of [
      ["spend-history", 35],
      ["spend-alert", 35],
      ["budget-window", 62],
      ["spend-day", 400],
      ["spend-audit", 400],
    ] as const) {
      for (const row of await tx.list(kind, "application", {
        limit: 32,
        oldestFirst: true,
        updatedThrough: now - days * day,
      }))
        await tx.remove(row.id, row.revision);
    }
    const [row] = await tx.list("spend-outbox", "application", { limit: 1, oldestFirst: true, updatedThrough: now });
    if (!row) return;
    const notice = parse<Notice | null>(row, null);
    if (!notice) return;
    notice.attempts = (notice.attempts ?? 0) + 1;
    await write(tx, row.id, row.kind, notice, now + 60000, row);
    return { id: row.id, notice, revision: row.revision + 1 };
  });
  if (!work) return;
  const { id, notice, revision } = work;
  try {
    if (!send) throw Error("Mail unavailable");
    await send(id.slice(7), notice);
    notice.delivery = "sent";
  } catch {
    if ((notice.attempts ?? 0) >= 3) notice.delivery = "failed";
  }
  await store.transaction(async (tx) => {
    const row = await tx.get(id);
    if (row?.revision !== revision) return;
    const retry = notice.delivery === "pending";
    await write(tx, id, retry ? "spend-outbox" : "spend-alert", notice, now + (retry ? 60000 : 0), row);
  });
}
export function schedule(store: RecordStore, send?: Deliver) {
  let active = false;
  const timer = setInterval(() => {
    if (active) return;
    active = true;
    void maintain(store, Date.now(), send)
      .catch(() => console.warn("[spending] Maintenance delayed"))
      .finally(() => {
        active = false;
      });
  }, 30000);
  timer.unref();
  return () => clearInterval(timer);
}
