export const DEFAULT_TURN_PAGE_SIZE = 20;

export function createTurnWindow<T>(
  turns: readonly T[],
  pageSize = DEFAULT_TURN_PAGE_SIZE,
  currentStart?: number | null,
  loadMore = 0,
) {
  const total = Array.isArray(turns) ? turns.length : 0;
  const safePage = Math.max(1, pageSize);
  const baseStart = currentStart == null ? Math.max(0, total - safePage) : Math.max(0, Math.min(currentStart, total));
  const start = Math.max(0, baseStart - Math.max(0, loadMore));
  return { visible: turns.slice(start), hiddenCount: start, start, total };
}
