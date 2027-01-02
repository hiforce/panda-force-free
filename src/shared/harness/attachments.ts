import { attachmentMetadata, validAttachmentIds } from "../../ai-core/browser.js";
import type { HarnessAttachment } from "./contracts.js";

export {
  DEFAULT_ATTACHMENT_BYTES as ATTACHMENT_MAX_BYTES,
  DEFAULT_COMPOSER_ATTACHMENTS as ATTACHMENT_MAX_COUNT,
  isReadyAttachment,
  uploadSizeIssue,
} from "../../ai-core/browser.js";

export const validHarnessAttachments = (ids: readonly unknown[]) => validAttachmentIds(ids, 20, 512);

/** Keep the private download route and integrity marker inside the authenticated PandaForce history. */
export function storedHarnessAttachment(attachment: HarnessAttachment): HarnessAttachment {
  const { checksum, url } = attachment;
  return {
    ...attachmentMetadata(attachment),
    ...(checksum === undefined ? {} : { checksum }),
    ...(url === undefined ? {} : { url }),
  };
}
