import type { RecordTransaction, StoredRecord } from "./contracts.js";
export function readRecord<T>(row: StoredRecord | null, corrupt: () => Error): T | null {
  if (!row) return null;
  try {
    return JSON.parse(row.data) as T;
  } catch {
    throw corrupt();
  }
}
export async function writeRecord(tx: RecordTransaction, id: string, kind: string, owner: string, value: unknown) {
  const previous = await tx.get(id);
  const record: StoredRecord = {
    id,
    kind,
    owner,
    revision: (previous?.revision ?? 0) + 1,
    data: JSON.stringify(value),
    updatedAt: Date.now(),
  };
  await tx.put(record, previous?.revision ?? null);
  return record.revision;
}
