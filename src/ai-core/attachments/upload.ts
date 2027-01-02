/** Existing defaults. An adapter may advertise tighter limits before upload. */
export const DEFAULT_ATTACHMENT_BYTES = 25 * 1024 * 1024;
export const DEFAULT_COMPOSER_ATTACHMENTS = 10;

export interface AttachmentRef {
  id: string;
  name: string;
  kind: "file" | "image";
}

export interface InputAttachment extends AttachmentRef {
  mimeType: string;
  bytes: number;
}

export function uploadSizeIssue(bytes: number, maxBytes = DEFAULT_ATTACHMENT_BYTES) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return "empty";
  if (bytes > maxBytes) return "tooLarge";
  return null;
}

type ReadyReceipt = AttachmentRef & { status: "ready" };
const hasLocation = (value: unknown) => typeof value === "string" && value !== "";

/** Shape validation only. A receipt never authorizes reading a resource. */
export function isReadyAttachment(
  value: unknown,
  location: "material" | "workspace",
): value is ReadyReceipt & Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return (
    item.status === "ready" &&
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    (item.kind === "file" || item.kind === "image") &&
    (location === "material" ? hasLocation(item.materialId) : hasLocation(item.url) || hasLocation(item.path))
  );
}

/** Resolve each immutable material once, in request order. The caller validates ID syntax and ownership. */
export function distinctMaterialRefs<T extends { materialId: string }>(refs: readonly T[]) {
  return new Set(refs.map((ref) => ref.materialId)).size === refs.length;
}

export function isComposerBatch(value: unknown, limit = DEFAULT_COMPOSER_ATTACHMENTS): value is unknown[] {
  return Array.isArray(value) && value.length <= limit;
}
