import { attachmentUrlName, canonicalAttachmentUrl } from "../attachment-urls.js";
import { stripAttachmentWorkspaceContext } from "../attachment-workspace.js";
import type { ComposerAttachment, NativeInput } from "../data-contracts.js";
import { stripSessionSkillContext } from "../session-skills.js";

interface ComposerInputPart {
  readonly type: string;
  readonly text?: string;
  readonly path?: string;
  readonly url?: string;
  readonly name?: string;
}

export function buildComposerInput(text: string, attachments: readonly ComposerAttachment[] = []): NativeInput[] {
  const input: NativeInput[] = text ? [{ type: "text", text }] : [];
  for (const attachment of attachments) {
    if (!attachment.url && !attachment.path) throw new Error("Attachment has no readable location");
    if (attachment.kind === "image")
      input.push(
        attachment.url ? { type: "image", url: attachment.url } : { type: "localImage", path: attachment.path || "" },
      );
    else
      input.push({
        type: "text",
        text: `Attached file: ${JSON.stringify(attachment.name)}\n${attachment.url || attachment.path}`,
      });
  }
  return input;
}

export function attachmentsFromInput(input: readonly ComposerInputPart[] = []): ComposerAttachment[] {
  return input.flatMap<ComposerAttachment>((part) => {
    if (part.type === "image" && /^(https:\/\/|\/api\/chat-materials\/original\?)/i.test(part.url || "")) {
      const url = canonicalAttachmentUrl(part.url) || part.url || "";
      return [{ id: url, url, name: part.name || attachmentUrlName(url), kind: "image", status: "ready" }];
    }
    if (part.type === "localImage" && part.path)
      return [
        {
          id: part.path,
          path: part.path,
          name: part.name || part.path.split(/[\\/]/).at(-1) || "image",
          kind: "image",
          status: "ready",
        },
      ];
    if (part.type === "text") {
      const files: ComposerAttachment[] = [];
      for (const match of (part.text || "").matchAll(/^Attached file: (".*")\n([^\n]+)$/gm)) {
        try {
          const url = /^(https:\/\/|\/api\/chat-materials\/original\?)/i.test(match[2])
            ? canonicalAttachmentUrl(match[2]) || match[2]
            : null;
          const name: unknown = JSON.parse(match[1]);
          if (typeof name !== "string") continue;
          files.push({
            id: url || match[2],
            ...(url ? { url } : { path: match[2] }),
            name,
            kind: "file",
            status: "ready",
          });
        } catch {}
      }
      return files;
    }
    return [];
  });
}

export function composerTextFromInput(input: readonly ComposerInputPart[] = []) {
  return stripSessionSkillContext(
    stripAttachmentWorkspaceContext(
      input
        .filter((part) => part.type === "text")
        .map((part) =>
          (part.text || "").replace(/^Attached file: (".*")\n([^\n]+)$/gm, (whole, name) => {
            try {
              JSON.parse(name);
              return "";
            } catch {
              return whole;
            }
          }),
        )
        .join("\n"),
    ),
  ).trim();
}

export function composerInputKey(input: readonly ComposerInputPart[] = []) {
  return JSON.stringify([
    stripSessionSkillContext(
      stripAttachmentWorkspaceContext(
        input
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n"),
      ),
    ).replace(
      /^(Attached file: ".*")\n([^\n]+)$/gm,
      (_whole, name, url) => `${name}\n${canonicalAttachmentUrl(url) || url}`,
    ),
    input
      .filter((part) => /image/i.test(part.type))
      .map((part) => part.path || canonicalAttachmentUrl(part.url) || part.url || ""),
  ]);
}
