import { request } from "../core/http-client.js";

const FILE_PREVIEW_TIMEOUT_MS = 30_000;

const TEXT_MAX_BYTES = 512 * 1024;
const PDF_MAX_BYTES = 25 * 1024 * 1024;
const tooLarge = () => new Error("This file is too large to preview.");
const unsupported = () => new Error("Preview is not available for this file type.");

async function readBytes(response: Response, limit: number, signal: AbortSignal) {
  if (signal.aborted || Number(response.headers.get("content-length")) > limit) {
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    throw tooLarge();
  }
  if (!response.body) throw new Error("File unavailable");
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  const chunks: Uint8Array[] = [];
  let size = 0;
  signal.addEventListener("abort", cancel, { once: true });
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      signal.throwIfAborted();
      if (!chunk.value.byteLength) {
        await new Promise<void>((resume) => setTimeout(resume, 0));
        continue;
      }
      size += chunk.value.byteLength;
      if (size > limit) throw tooLarge();
      chunks.push(chunk.value);
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export async function withPreviewDeadline<T>(cancellation: AbortSignal, read: (signal: AbortSignal) => Promise<T>) {
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(FILE_PREVIEW_TIMEOUT_MS)]);
  try {
    return await read(signal);
  } catch (error) {
    // Fetch implementations can report a generic abort instead of the signal's reason.
    signal.throwIfAborted();
    throw error;
  }
}

export async function readFilePreview(url: string, name: string, cancellation: AbortSignal) {
  const pdf = /\.pdf$/i.test(name);
  const bytes = await withPreviewDeadline(cancellation, async (signal) => {
    const response = await request(url, { signal, cache: "no-store" });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error("File unavailable");
    }
    return readBytes(response, pdf ? PDF_MAX_BYTES : TEXT_MAX_BYTES, signal);
  });
  if (pdf && new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") return { kind: "pdf", bytes } as const;

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw unsupported();
  }
  // eslint-disable-next-line no-control-regex -- Binary control bytes cannot be presented as source.
  if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) throw unsupported();
  return { kind: "text", text } as const;
}
