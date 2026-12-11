export function discardResponse(response: Response) {
  void response.body?.cancel().catch(() => {});
}

/** Abort owns the wait even when a transport returns late or ignores its signal. */
export function requestWithAbort(
  send: typeof fetch,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    const pending = Promise.resolve().then(() => {
      signal.throwIfAborted();
      return send(url, { ...init, redirect: "error", signal });
    });
    void pending.then(
      (response) => {
        if (settled || signal.aborted) {
          discardResponse(response);
          onAbort();
          return;
        }
        settled = true;
        cleanup();
        resolve(response);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      },
    );
  });
}
