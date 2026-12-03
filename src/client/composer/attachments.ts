import type { ComposerAttachment } from "../../shared/data-contracts.js";
import { isRecord } from "../../shared/records.js";
import { HttpJsonError, readJsonResponse } from "../core/http-json.js";

export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;
export const ATTACHMENT_MAX_COUNT = 10;

const attachmentExtensions: Readonly<Record<string, string | undefined>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const hasLocation = (value: unknown) => typeof value === "string" && value !== "";

export async function readAttachmentReceipt(response: Response, material: boolean): Promise<ComposerAttachment> {
  const result = await readJsonResponse(response);
  const attachment = isRecord(result) ? result.attachment : null;
  if (
    !isRecord(attachment) ||
    attachment.status !== "ready" ||
    typeof attachment.id !== "string" ||
    typeof attachment.name !== "string" ||
    (attachment.kind !== "file" && attachment.kind !== "image") ||
    !(material ? hasLocation(attachment.materialId) : hasLocation(attachment.url) || hasLocation(attachment.path))
  )
    throw new HttpJsonError(response.status, null, "invalidResponse");
  return {
    ...attachment,
    id: attachment.id,
    name: attachment.name,
    kind: attachment.kind,
    status: attachment.status,
    path: typeof attachment.path === "string" ? attachment.path : undefined,
    url: typeof attachment.url === "string" ? attachment.url : undefined,
    materialId: typeof attachment.materialId === "string" ? attachment.materialId : undefined,
  };
}

interface ClipboardFiles {
  files?: ArrayLike<File>;
  items?: ArrayLike<{ kind: string; getAsFile?(): File | null }>;
}

export function filesFromClipboard(clipboardData: ClipboardFiles | null | undefined, { now = () => new Date() } = {}) {
  let files = Array.from(clipboardData?.files || []);
  // Read getAsFile synchronously while the paste event still grants access.
  // Use one representation so browsers exposing both lists do not duplicate files.
  if (!files.length)
    files = Array.from(clipboardData?.items || [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile?.() ?? null)
      .filter((file) => file !== null);
  return files.map((file, index) => {
    if (file.name?.trim()) return file;
    const extension = attachmentExtensions[file.type];
    const stamp = now().toISOString().replace(/[-:.]/g, "");
    const name = `clipboard-${stamp}-${index + 1}${extension ? `.${extension}` : ""}`;
    return new File([file], name, { type: file.type, lastModified: file.lastModified });
  });
}
