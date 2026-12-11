import { OAuthError } from "./errors.js";
import { setImmediate } from "node:timers/promises";
import { discardResponse, requestWithAbort } from "../response-lifetime.js";

export interface OAuthJsonTransport {
  request(url: string, init: RequestInit): Promise<Record<string, unknown>>;
}

async function readOAuthJson(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  if (!response.headers.get("content-type")?.toLowerCase().includes("application/json") || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw new OAuthError("invalidOAuthResponse");
  }
  const reader = response.body.getReader();
  let rejectRead: ((error: unknown) => void) | undefined;
  let done = false;
  const onAbort = () => {
    void reader.cancel().catch(() => {});
    rejectRead?.(new OAuthError("authorizationUnavailable"));
  };
  const next = () =>
    new Promise<Awaited<ReturnType<typeof reader.read>>>((resolve, reject) => {
      if (signal.aborted) return reject(new OAuthError("authorizationUnavailable"));
      rejectRead = reject;
      void reader.read().then(resolve, reject);
    });
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    for (let parts = 0; ; parts++) {
      if (parts >= 16384) throw new OAuthError("invalidOAuthResponse");
      if (parts && parts % 64 === 0) await setImmediate();
      const part = await next();
      rejectRead = undefined;
      if (signal.aborted) throw new OAuthError("authorizationUnavailable");
      if (part.done) {
        done = true;
        break;
      }
      bytes += part.value.length;
      if (bytes > maxBytes) throw new OAuthError("invalidOAuthResponse");
      if (part.value.length) chunks.push(part.value);
    }
    let value: unknown;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw new OAuthError("invalidOAuthResponse");
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new OAuthError("invalidOAuthResponse");
    return value as Record<string, unknown>;
  } finally {
    signal.removeEventListener("abort", onAbort);
    rejectRead = undefined;
    if (!done) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** One bounded request; callers must persist dispatch before exchanging or rotating a token. */
export class OAuthHttp implements OAuthJsonTransport {
  constructor(
    private send: typeof fetch = fetch,
    private timeoutMs = 15000,
    private maxBytes = 65536,
  ) {}
  async request(url: string, init: RequestInit): Promise<Record<string, unknown>> {
    const callerSignal = init.signal ?? undefined;
    if (callerSignal?.aborted) throw new OAuthError("authorizationUnavailable");
    const controller = new AbortController();
    const onCallerAbort = () => controller.abort(callerSignal?.reason);
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response | undefined;
    try {
      response = await requestWithAbort(this.send, url, init, controller.signal);
      if (response.status === 429) throw new OAuthError("authorizationRateLimited", response.status);
      if ([400, 401, 403].includes(response.status)) throw new OAuthError("authorizationRejected", response.status);
      if (!response.ok) throw new OAuthError("authorizationUnavailable", response.status);
      return await readOAuthJson(response, controller.signal, this.maxBytes);
    } catch (error) {
      controller.abort();
      if (error instanceof OAuthError) throw error;
      throw new OAuthError("authorizationUnavailable");
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", onCallerAbort);
      if (response?.body && !response.body.locked) discardResponse(response);
    }
  }
}
