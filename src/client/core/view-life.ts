let lifetime = new AbortController();
export function releaseViews() {
  lifetime.abort();
  lifetime = new AbortController();
}
export function onRelease(off?: () => void) {
  if (off) lifetime.signal.addEventListener("abort", off, { once: true });
}
export function attach(node: HTMLElement) {
  document.body.append(node);
  onRelease(() => node.remove());
}
export function listen<K extends keyof WindowEventMap>(
  target: Window | typeof globalThis,
  key: K,
  handler: (event: WindowEventMap[K]) => void,
): void;
export function listen<K extends keyof DocumentEventMap>(
  target: Document,
  key: K,
  handler: (event: DocumentEventMap[K]) => void,
): void;
export function listen<E extends Event>(target: EventTarget, key: string, handler: (event: E) => void): void;
export function listen(target: EventTarget, key: string, handler: (event: never) => void) {
  target.addEventListener(key, handler as EventListener, { signal: lifetime.signal });
}
const subscriptions = new Set<() => void>();
function changed() {
  for (const notify of subscriptions) notify();
}
export function onVisible(refresh: () => void, cooldown = 3000, signal = lifetime.signal, pause?: () => void) {
  if (signal.aborted || typeof document === "undefined") return () => {};
  let next = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  function notify() {
    clearTimeout(timer);
    if (document.hidden) {
      pause?.();
      return;
    }
    function run() {
      next = Date.now() + cooldown;
      refresh();
    }
    const delay = next - Date.now();
    if (delay > 0) timer = setTimeout(run, delay);
    else run();
  }
  function dispose() {
    clearTimeout(timer);
    subscriptions.delete(notify);
    if (!subscriptions.size) document.removeEventListener("visibilitychange", changed);
    signal.removeEventListener("abort", dispose);
  }
  if (!subscriptions.size) document.addEventListener("visibilitychange", changed);
  subscriptions.add(notify);
  signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
export function resizeRefresh(refresh: () => void) {
  let timer: ReturnType<typeof setTimeout>;
  listen(window, "resize", () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 150);
  });
  onRelease(() => clearTimeout(timer));
}
