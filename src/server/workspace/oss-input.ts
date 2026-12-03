import { attachmentUrlName, canonicalAttachmentUrl } from "../../shared/attachment-urls.js";
import type { NativeInput } from "../../shared/data-contracts.js";
import { isRecord } from "../../shared/records.js";

// Keep complete inputs below the shared daemon message ceiling.
const MAX_INLINE_INPUT_BYTES = 60 * 1024 * 1024;
const IMAGE_REFERENCE = /^Attached image: ("[^\n]*")\n(https:\/\/[^\n]+)$/gm;

function inlineImagePart(part: unknown): part is Record<string, unknown> & { type: "image"; url: string } {
  return isRecord(part) && part.type === "image" && typeof part.url === "string" && /^data:image\//i.test(part.url);
}

/** Restore readable attachment references without persisting inline image bytes. */
export function createOssInputPresenter(urlPrefix: string) {
  const presentInput = (input: unknown[]) => {
    const references: { url: string; marker: string }[] = [];
    for (const part of input) {
      if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") continue;
      for (const match of part.text.matchAll(IMAGE_REFERENCE)) {
        const url = canonicalAttachmentUrl(match[2], urlPrefix);
        if (!url) continue;
        try {
          if (JSON.parse(match[1]) === attachmentUrlName(url)) references.push({ url, marker: match[0] });
        } catch {
          /* Unrelated text is not attachment metadata. */
        }
      }
    }
    const images = input.filter(inlineImagePart);
    if (!references.length || images.length !== references.length) return input;
    let imageIndex = 0;
    return input.flatMap((part) => {
      if (inlineImagePart(part)) return [{ ...part, url: references[imageIndex++].url }];
      if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") return [part];
      let text = part.text;
      for (const reference of references) text = text.replaceAll(reference.marker, "");
      if (text === part.text) return [part];
      return text.trim() ? [{ ...part, text: text.trim() }] : [];
    });
  };
  function present<T>(value: T): T;
  function present(value: unknown): unknown {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      const input = presentInput(value);
      let changed = input !== value;
      const result = input.map((item) => {
        const next = present(item);
        changed ||= next !== item;
        return next;
      });
      return changed ? result : value;
    }
    if (!isRecord(value)) return value;
    let result = value;
    for (const [key, child] of Object.entries(value)) {
      const next = present(child);
      if (next !== child) {
        if (result === value) result = { ...value };
        result[key] = next;
      }
    }
    return result;
  }
  return present;
}

/** Refresh signed links and inline only image inputs required by the native protocol. */
export function createOssInputPreparer({
  urlPrefix,
  keyFromUrl,
  sign,
  inlineImage,
}: {
  urlPrefix: string;
  keyFromUrl(value: string): string;
  sign(key: string): Promise<string>;
  inlineImage(key: string): Promise<string>;
}) {
  function prepareInput(input: readonly NativeInput[]): Promise<NativeInput[]>;
  async function prepareInput(input: unknown): Promise<unknown> {
    if (!Array.isArray(input)) return input;
    const signed = new Map<string, Promise<string>>();
    const images = new Map<string, Promise<string>>();
    const refresh = (value: string) => {
      if (!canonicalAttachmentUrl(value, urlPrefix)) return Promise.resolve(value);
      const key = keyFromUrl(value);
      const pending = signed.get(key) ?? sign(key);
      signed.set(key, pending);
      return pending;
    };
    const prepared: unknown[] = [];
    let inputBytes = 2;
    const candidates: readonly unknown[] = input;
    for (const part of candidates) {
      let parts: unknown[];
      if (
        isRecord(part) &&
        part.type === "image" &&
        typeof part.url === "string" &&
        canonicalAttachmentUrl(part.url, urlPrefix)
      ) {
        const key = keyFromUrl(part.url);
        const pending = images.get(key) ?? inlineImage(key);
        images.set(key, pending);
        const [url, source] = await Promise.all([pending, refresh(part.url)]);
        parts = [
          { type: "text", text: `Attached image: ${JSON.stringify(attachmentUrlName(part.url))}\n${source}` },
          { ...part, url },
        ];
      } else if (isRecord(part) && part.type === "text" && typeof part.text === "string") {
        let text = part.text;
        for (const match of part.text.matchAll(/^Attached file: (".*")\n([^\n]+)$/gm)) {
          try {
            JSON.parse(match[1]);
          } catch {
            continue;
          }
          const url = await refresh(match[2]);
          text = text.replace(match[0], `Attached file: ${match[1]}\n${url}`);
        }
        parts = [{ ...part, text }];
      } else parts = [part];
      for (const value of parts) {
        inputBytes += Buffer.byteLength(JSON.stringify(value) || "null") + 1;
        if (inputBytes > MAX_INLINE_INPUT_BYTES)
          throw new Error("Combined image inputs are too large; send fewer images at a time");
        prepared.push(value);
      }
    }
    return prepared;
  }
  return prepareInput;
}
