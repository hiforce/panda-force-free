export interface MemoryPriorityInput {
  recordedAt?: number;
  confirmations?: number;
}
const day = 86_400_000;
// Bound the freshness bonus so that an old exact match remains retrievable.
export function memoryPriority(entry: MemoryPriorityInput, now: number) {
  if (entry.recordedAt === undefined) return 0;
  const age = Math.max(0, now - entry.recordedAt) / day;
  return (0.08 + Math.min(3, entry.confirmations ?? 0) * 0.04) * Math.pow(0.5, age / 90);
}

export function rankMemories<T extends MemoryPriorityInput & { id: string }>(
  entries: readonly T[],
  now: number,
  ranks?: ReadonlyMap<string, number>,
) {
  const weight = (entry: T) => ranks?.get(entry.id) ?? memoryPriority(entry, now);
  return [...entries].sort((a, b) => weight(b) - weight(a));
}
