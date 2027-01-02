export interface MemoryScope {
  readonly kind: "project" | "assistant" | "twin" | "user";
  readonly id: string;
  readonly actor: string;
  readonly revision: string;
}
export interface MemoryEvidence<T> {
  readonly scope: MemoryScope;
  readonly id: string;
  readonly revision: string;
  readonly sources: readonly string[];
  readonly value: T;
}
export type MemoryPolicy = (scope: MemoryScope, action: "read" | "write" | "consolidate") => Promise<boolean>;
export interface MemorySource<T> {
  retrieve(scope: MemoryScope, query: string): Promise<readonly MemoryEvidence<T>[]>;
}
export interface MemoryWriter<T> {
  write(scope: MemoryScope, evidence: readonly MemoryEvidence<T>[]): Promise<void>;
}
export interface MemoryConsolidator<T> {
  consolidate(scope: MemoryScope, evidence: readonly MemoryEvidence<T>[]): Promise<void>;
}
// The storage adapter must compare the grant revision again inside its write transaction.
export function scopedMemory<T>(
  scope: MemoryScope,
  policy: MemoryPolicy,
  source: MemorySource<T> & Partial<MemoryWriter<T> & MemoryConsolidator<T>>,
  readOnly = true,
) {
  const binding = Object.freeze({ ...scope });
  if (!binding.actor || !binding.id || !binding.revision) throw Error("memoryScope");
  async function check(action: Parameters<MemoryPolicy>[1]) {
    if ((action !== "read" && readOnly) || !(await policy(binding, action))) throw Error("memoryDenied");
  }
  function validate(rows: readonly MemoryEvidence<T>[]) {
    for (const { scope: s, id, revision } of rows) {
      if (
        !id ||
        !revision ||
        s.kind !== binding.kind ||
        s.id !== binding.id ||
        s.actor !== binding.actor ||
        s.revision !== binding.revision
      )
        throw Error("memoryScope");
    }
    return rows;
  }
  return {
    async retrieve(query: string) {
      await check("read");
      const rows = await source.retrieve(binding, query);
      await check("read");
      return validate(rows);
    },
    async write(rows: readonly MemoryEvidence<T>[]) {
      await check("write");
      if (!source.write) throw Error("memoryDenied");
      return source.write(binding, validate(rows));
    },
    async consolidate(rows: readonly MemoryEvidence<T>[]) {
      await check("consolidate");
      if (!source.consolidate) throw Error("memoryDenied");
      return source.consolidate(binding, validate(rows));
    },
  };
}
