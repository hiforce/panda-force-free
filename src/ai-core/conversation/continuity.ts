/** Scope is an opaque host binding to page, actor, room and authorization revision.
 * Stores must expire records, deduplicate deliveries and return newest first. */
export interface ContinuityStore<T> {
  read(scope: string, limit: number): Promise<readonly ContinuityStamp<T>[]>;
  append(scope: string, stamp: ContinuityStamp<T>): Promise<void>;
}
export interface ContinuityStamp<T> {
  delivery: string;
  until: number;
  value: T;
}
// Never promote an older match over a gap in the current page.
export function verifiedWindow<T>(
  stamps: readonly ContinuityStamp<T>[],
  expected: readonly string[],
  limit: number,
  now: number,
) {
  const result: T[] = [];
  if (!Number.isSafeInteger(limit) || !Number.isFinite(now)) return result;
  const seen = new Set<string>();
  for (let i = 0; i < Math.min(limit, expected.length); i++) {
    const row = stamps[i];
    if (
      !row ||
      !row.delivery ||
      seen.has(row.delivery) ||
      !Number.isFinite(row.until) ||
      row.until <= now ||
      row.delivery !== expected[i]
    )
      break;
    seen.add(row.delivery);
    result.push(row.value);
  }
  return result;
}
