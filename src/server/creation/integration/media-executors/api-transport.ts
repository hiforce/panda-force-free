import { setImmediate } from "node:timers/promises";
import { isRecord } from "../../../../shared/records.js";
import { discardResponse, requestWithAbort } from "../../../security/response-lifetime.js";
import { MediaExecutorError, type MediaConnection } from "../../media-executors/contracts.js";

export { discardResponse };

export const imageLimit = 32 * 1024 * 1024;
export const imagePayloadLimit = Math.ceil(imageLimit / 3) * 4 + 65536;
export const videoLimit = 32 * 1024 * 1024;
export const taskPattern = /^[a-z\d][a-z\d_-]{0,159}$/i;
const minResponseParts = 16384;
const yieldEveryParts = 64;

export interface MediaApiTransportOptions {
  authHeaders(apiKey: string): HeadersInit;
  downloadHosts: readonly string[];
  allowDownloadHost?(hostname: string): boolean;
  send?: typeof fetch;
}

export interface MediaApiTransport {
  request(
    connection: MediaConnection,
    path: string,
    signal: AbortSignal,
    body?: object,
    options?: { accept?: string; baseUrl?: string },
  ): Promise<Response>;
  download(value: unknown, signal: AbortSignal, limit: number): Promise<Buffer>;
}

export const bearerAuth = (apiKey: string): HeadersInit => ({ Authorization: "Bearer " + apiKey });
export const headerAuth =
  (name: string) =>
  (apiKey: string): HeadersInit => ({ [name]: apiKey });
export const prefixedAuth =
  (prefix: string) =>
  (apiKey: string): HeadersInit => ({ Authorization: prefix + apiKey });

export function remoteError(status: number, submission: boolean) {
  if (status === 401 || status === 403) return new MediaExecutorError("authentication");
  if (status === 429) return new MediaExecutorError("rateLimited");
  if (status >= 500) return new MediaExecutorError(submission ? "uncertain" : "unavailable");
  return new MediaExecutorError(status === 404 ? "notFound" : "failed");
}

function abortReason(signal: AbortSignal): unknown {
  try {
    signal.throwIfAborted();
  } catch (error) {
    return error;
  }
  return new MediaExecutorError("unavailable");
}

export async function responseBytes(response: Response, limit: number, signal: AbortSignal) {
  if (signal.aborted) {
    discardResponse(response);
    signal.throwIfAborted();
  }
  if (!response.body || Number(response.headers.get("content-length") ?? 0) > limit) {
    discardResponse(response);
    throw new MediaExecutorError("invalidResult");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const maxParts = Math.max(minResponseParts, Math.ceil(limit / 1024));
  let size = 0;
  let done = false;
  let cancelled = false;
  let rejectRead: ((error: unknown) => void) | undefined;
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    void reader.cancel().catch(() => {});
  };
  const onAbort = () => {
    cancel();
    rejectRead?.(abortReason(signal));
  };
  const next = () =>
    new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
      if (signal.aborted) {
        cancel();
        reject(abortReason(signal));
        return;
      }
      rejectRead = reject;
      void reader.read().then(resolve, reject);
    });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    for (let parts = 0; ; parts++) {
      if (parts >= maxParts) throw new MediaExecutorError("invalidResult");
      if (parts > 0 && parts % yieldEveryParts === 0) await setImmediate();
      signal.throwIfAborted();
      const chunk = await next();
      rejectRead = undefined;
      signal.throwIfAborted();
      if (chunk.done) {
        done = true;
        break;
      }
      if (!chunk.value.byteLength) continue;
      size += chunk.value.byteLength;
      if (size > limit) throw new MediaExecutorError("invalidResult");
      chunks.push(chunk.value);
    }
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", onAbort);
    rejectRead = undefined;
    if (!done) cancel();
    else reader.releaseLock();
  }
  if (!size) throw new MediaExecutorError("invalidResult");
  return Buffer.concat(chunks, size);
}

export function expectRecord(value: unknown) {
  if (!isRecord(value)) throw new MediaExecutorError("invalidResult");
  return value;
}

export function expectFirstRecord(value: unknown) {
  if (!Array.isArray(value) || value.length === 0) throw new MediaExecutorError("invalidResult");
  return expectRecord(value[0]);
}

export function decodeBase64Image(value: unknown) {
  if (typeof value !== "string" || !value || value.length > Math.ceil(imageLimit / 3) * 4)
    throw new MediaExecutorError("invalidResult");
  const bytes = Buffer.from(value, "base64");
  if (!bytes.length || bytes.length > imageLimit || bytes.toString("base64") !== value)
    throw new MediaExecutorError("invalidResult");
  return bytes;
}

export async function readJsonPayload(response: Response, limit: number, signal: AbortSignal) {
  try {
    return expectRecord(JSON.parse((await responseBytes(response, limit, signal)).toString("utf8")));
  } catch {
    signal.throwIfAborted();
    throw new MediaExecutorError("invalidResult");
  }
}

/** Shared bounded HTTP and output download boundary for media API protocol adapters. */
export function createApiTransport({
  authHeaders,
  downloadHosts,
  allowDownloadHost,
  send = fetch,
}: MediaApiTransportOptions): MediaApiTransport {
  async function request(
    connection: MediaConnection,
    path: string,
    signal: AbortSignal,
    body?: object,
    options: { accept?: string; baseUrl?: string } = {},
  ) {
    signal.throwIfAborted();
    let response: Response;
    try {
      const multipart = body instanceof FormData;
      const headers = new Headers(authHeaders(connection.apiKey));
      if (body && !multipart) headers.set("content-type", "application/json");
      if (options.accept) headers.set("accept", options.accept);
      response = await requestWithAbort(
        send,
        (options.baseUrl ?? connection.baseUrl) + path,
        {
          method: body ? "POST" : "GET",
          headers,
          ...(body ? { body: multipart ? body : JSON.stringify(body) } : {}),
        },
        signal,
      );
    } catch (error) {
      if (signal.aborted) throw error;
      throw new MediaExecutorError(body ? "uncertain" : "unavailable");
    }
    if (!response.ok) {
      discardResponse(response);
      throw remoteError(response.status, !!body);
    }
    return response;
  }

  async function download(value: unknown, signal: AbortSignal, limit: number) {
    let url: URL;
    try {
      if (typeof value !== "string" || value.length > 8192) throw Error();
      url = new URL(value);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        url.port ||
        url.hash ||
        (!downloadHosts.includes(url.hostname) && !allowDownloadHost?.(url.hostname))
      )
        throw Error();
    } catch {
      throw new MediaExecutorError("invalidResult");
    }
    const response = await requestWithAbort(send, url.href, {}, signal);
    if (!response.ok) {
      discardResponse(response);
      throw remoteError(response.status, false);
    }
    return responseBytes(response, limit, signal);
  }

  return { request, download };
}
