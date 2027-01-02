import type { AttachmentRef } from "./upload.js";

/** Only pass complete, authorized messages in chronological order from one conversation. */
export function recentMaterials<T extends AttachmentRef>(
  messages: readonly { materials?: readonly T[] }[],
  maxItems: number,
) {
  const result = new Map<string, T>();
  for (let i = messages.length - 1; i >= 0 && result.size < maxItems; i--) {
    for (const material of messages[i]!.materials ?? []) {
      if (result.size >= maxItems) break;
      if (!result.has(material.id)) result.set(material.id, material);
    }
  }
  return result;
}

/** UTF-16 offsets match the existing material tool protocol. Never split a surrogate pair at a page boundary. */
export function materialTextPage(text: string, offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return null;
  if (offset > 0 && /[\uD800-\uDBFF]/.test(text.charAt(offset - 1)) && /[\uDC00-\uDFFF]/.test(text.charAt(offset)))
    return null;
  let end = Math.min(offset + 4000, text.length);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  return { content: text.slice(offset, end), offset, length: text.length, nextOffset: end < text.length ? end : null };
}
