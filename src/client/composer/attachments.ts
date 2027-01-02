import { isReadyAttachment } from "../../shared/harness/attachments.js";
export { ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_COUNT, uploadSizeIssue } from "../../shared/harness/attachments.js";
import type { ComposerAttachment } from "../../shared/data-contracts.js";
import { isRecord } from "../../shared/records.js";
import { HttpJsonError, readJsonResponse } from "../core/http-json.js";

const attachmentExtensions: Readonly<Record<string, string | undefined>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export async function readAttachmentReceipt(response: Response, material: boolean): Promise<ComposerAttachment> {
  const result = await readJsonResponse(response);
  const attachment = isRecord(result) ? result.attachment : null;
  if (!isReadyAttachment(attachment, material ? "material" : "workspace"))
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
