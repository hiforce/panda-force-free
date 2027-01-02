export type ModelProtocol = "chat-completions" | "responses";
export function modelPath(protocol: ModelProtocol) {
  return protocol === "responses" ? "/responses" : "/chat/completions";
}

export interface ModelCall {
  protocol: ModelProtocol;
  body: string;
  signal: AbortSignal;
}
export type ModelTransport = (path: string, init: RequestInit) => Promise<Response>;

// The adapter owns the trusted origin, credentials and network implementation.
export async function sendModelRequest(call: ModelCall, send: ModelTransport) {
  call.signal.throwIfAborted();
  const response = await send(modelPath(call.protocol), {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream, application/json" },
    body: call.body,
    redirect: "error",
    signal: call.signal,
  });
  const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (response.ok && response.body && (mime === "text/event-stream" || mime === "application/json"))
    return { ok: true as const, response, streaming: mime === "text/event-stream" };
  await response.body?.cancel().catch(() => {});
  return { ok: false as const, status: response.status >= 400 && response.status < 600 ? response.status : 502 };
}
