import type { Translate } from "../../shared/i18n/messages.js";
import { LazyRuntime, RuntimeLoadError } from "../core/lazy-runtime.js";
import { isModuleNetworkError } from "../core/module-network-error.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { busyStatus } from "../ui/busy-indicator.js";

type Surface<A extends unknown[]> = { show(host: HTMLElement, ...args: A): void; hide(): void };

/** Keep the latest route only, including when a user leaves during the module download. */
export function lazySurface<T, A extends unknown[]>(
  t: Translate,
  evaluate: (entry: number) => Promise<T>,
  mount: (runtime: T) => Surface<A>,
): Surface<A> {
  const runtime = new LazyRuntime({ prime: async () => {}, evaluate, isTransferFailure: isModuleNetworkError });
  let epoch = 0;
  let surface: Surface<A> | undefined;
  let fatal = false;
  function show(host: HTMLElement, ...args: A) {
    const current = ++epoch;
    if (surface) return surface.show(host, ...args);
    function failed(retry: boolean) {
      if (current !== epoch) return;
      fatal = !retry;
      setMessageHtml(
        host,
        `<div class="content-workspace-recovery"><p role="alert">${messageHtml(retry ? "common.pageLoadFailed" : "common.pageReloadRequired", undefined, t)}</p><button class="wb-button" type="button" data-surface-retry>${messageHtml(retry ? "common.retry" : "common.reloadWorkspace", undefined, t)}</button></div>`,
      );
      host.querySelector("[data-surface-retry]")?.addEventListener(
        "click",
        () => {
          if (current === epoch) retry ? show(host, ...args) : location.reload();
        },
        { once: true },
      );
    }
    if (fatal) return failed(false);
    setMessageHtml(
      host,
      `<p class="busy-status busy-status-panel" role="status">${busyStatus(t, "common.pageLoading")}</p>`,
    );
    void runtime
      .load()
      .then((module) => {
        if (epoch !== current) return;
        surface = mount(module);
        surface.show(host, ...args);
      })
      .catch((error: unknown) => {
        if (epoch !== current) return;
        surface?.hide();
        surface = undefined;
        failed(error instanceof RuntimeLoadError && error.retryable);
      });
  }
  return {
    show,
    hide() {
      epoch++;
      surface?.hide();
    },
  };
}
