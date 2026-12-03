/** Owns event handlers and timers so a feature can be disposed or mounted again. */
export function createLifecycle() {
  const cleanups = new Set<() => void>();
  let disposed = false;

  function on<K extends keyof WindowEventMap>(
    target: Window | typeof globalThis,
    event: K,
    listener: (event: WindowEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  function on<K extends keyof DocumentEventMap>(
    target: Document,
    event: K,
    listener: (event: DocumentEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  function on<E extends Event>(
    target: EventTarget,
    event: string,
    listener: (event: E) => void,
    options?: boolean | AddEventListenerOptions,
  ): void;
  function on(
    target: EventTarget,
    event: string,
    listener: (event: never) => void,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (disposed) return;
    const handler = listener as EventListener;
    target.addEventListener(event, handler, options);
    cleanups.add(() => target.removeEventListener(event, handler, options));
  }

  return {
    on,
    interval(callback: () => void, milliseconds: number) {
      if (disposed) return;
      const timer = setInterval(callback, milliseconds);
      cleanups.add(() => clearInterval(timer));
      return timer;
    },
    timeout(callback: () => void, milliseconds: number) {
      if (disposed) return;
      const cleanup = () => clearTimeout(timer);
      const timer = setTimeout(() => {
        cleanups.delete(cleanup);
        callback();
      }, milliseconds);
      cleanups.add(cleanup);
      return timer;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const cleanup of cleanups) cleanup();
      cleanups.clear();
    },
  };
}
