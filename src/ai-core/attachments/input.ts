import type { AttachmentRef, InputAttachment } from "./upload.js";

export function validAttachmentIds(
  ids: readonly unknown[],
  maxCount: number,
  maxLength: number,
): ids is readonly string[] {
  return ids.length <= maxCount && ids.every((id) => typeof id === "string" && id.length <= maxLength);
}

export function supportsImageInput(capabilities: { imageInput: boolean } | null, model?: { imageInput?: boolean }) {
  return capabilities?.imageInput === true && model?.imageInput !== false;
}

/** Never silently downgrade an image to a generic file. */
export function supportsAttachments(
  capabilities: { imageInput: boolean; fileInput: boolean } | undefined,
  attachments: readonly Pick<AttachmentRef, "kind">[],
) {
  return attachments.every(({ kind }) =>
    kind === "image" ? capabilities?.imageInput === true : kind === "file" && capabilities?.fileInput === true,
  );
}

export function imageBudgetInputs(attachments: readonly Pick<InputAttachment, "kind" | "bytes">[]) {
  return attachments.filter((attachment) => attachment.kind === "image").map(({ bytes }) => ({ bytes }));
}

/** Internal history metadata only. IDs are adapter-local and may themselves be sensitive. */
export function attachmentMetadata({ id, name, kind, mimeType, bytes }: InputAttachment): InputAttachment {
  return { id, name, kind, mimeType, bytes };
}

export type PromptPart<F, V> =
  | { type: "text"; text: string }
  | { type: "image"; attachment: F }
  | { type: "file"; attachment: F }
  | { type: "evidence"; image: V };

/** Model input order is significant. Evidence numbering refers to the trailing visual segments.
 * Adapters alone resolve the authorized objects into local paths, bytes or provider handles.
 */
export function orderedPromptParts<F extends Pick<AttachmentRef, "kind">, V>(input: {
  text: string;
  attachments: readonly F[];
  visualEvidence?: readonly V[];
}): PromptPart<F, V>[] {
  const parts: PromptPart<F, V>[] = [{ type: "text", text: input.text }];
  for (const attachment of input.attachments) parts.push({ type: attachment.kind, attachment });
  for (const image of input.visualEvidence ?? []) parts.push({ type: "evidence", image });
  return parts;
}
