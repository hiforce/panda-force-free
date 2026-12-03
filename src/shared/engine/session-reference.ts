export const harnessConversationId = (id: string) => `harness:${id}`;
export function harnessId(id: unknown): string | null {
  return typeof id === "string" && /^harness:[a-f0-9-]{36}$/.test(id) ? id.slice(8) : null;
}

/** Accept only the public native or managed conversation reference, never arbitrary namespaces. */
export function validSessionReference(value: unknown): value is string {
  return typeof value === "string" && (/^[a-z0-9_-]{1,128}$/i.test(value) || harnessId(value) !== null);
}
