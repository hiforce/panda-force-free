interface Entry {
  id: string;
  key: string;
  scope: string;
  title?: string;
  value: string | null;
  annotations?: { path?: readonly string[]; aliases?: readonly string[]; keywords?: readonly string[] };
}
/** Select an overlapping, topic-ordered batch, including relevant support under other paths. */
export function consolidationWindow<T extends Entry>(eligible: readonly T[], start: number, size = 32) {
  const topic = (e: T) => [e.scope, ...(e.annotations?.path ?? []), e.title ?? e.key].join("/");
  const rows = [...eligible].sort((a, b) => topic(a).localeCompare(topic(b)) || a.id.localeCompare(b.id));
  const cursor = start < rows.length ? start : 0;
  // Reserve space for related facts under different model-assigned paths.
  const entries = rows.slice(cursor, cursor + size);
  if (rows.length > size) {
    const labels = (e: T) =>
      [e.title, ...(e.annotations?.aliases ?? []), ...(e.annotations?.keywords ?? [])].flatMap((x) =>
        x ? [x.normalize("NFKC").toLowerCase()] : [],
      );
    const frequency = new Map<string, number>();
    for (const row of rows) for (const term of labels(row)) frequency.set(term, (frequency.get(term) ?? 0) + 1);
    const wanted = new Set(entries.flatMap(labels));
    const values = new Set(entries.map((e) => e.value));
    const scopes = new Set(entries.map((e) => e.scope));
    const extra = rows
      .filter((e) => !entries.includes(e) && scopes.has(e.scope))
      .map((e) => ({
        e,
        score:
          (values.has(e.value) ? 2 : 0) +
          labels(e).reduce((sum, key) => sum + (wanted.has(key) ? 1 / frequency.get(key)! : 0), 0),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.floor(size / 4));
    entries.push(...extra.map((x) => x.e));
  }
  return {
    entries,
    through: Math.min(rows.length, cursor + size),
    next: cursor + size >= rows.length ? 0 : cursor + size - Math.max(1, Math.floor(size / 8)),
  };
}
