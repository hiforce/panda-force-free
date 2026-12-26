import { releaseViews } from "../core/view-life.js";
import { createLifecycle } from "../core/lifecycle.js";
import type { ApplicationPorts } from "./ports.js";
import type { createStartupSessionReads } from "./startup-session-reads.js";

type CleanupEvent = CustomEvent<{ waitUntil(promise: Promise<void>): void }>;

export function assembleStartup({
  sessionReads,
  boot,
  bindRetries,
  bindModelLogout,
  stopSynchronization,
  clearSessionCaches,
  disposeViews,
  saveComposerDraft,
}: {
  sessionReads: ReturnType<typeof createStartupSessionReads>;
  boot(lifetime: ReturnType<typeof createLifecycle>): Promise<void>;
  bindRetries(): void;
  bindModelLogout(): void;
  stopSynchronization(): void;
  clearSessionCaches(): Promise<void>;
  disposeViews(): void;
  saveComposerDraft(): void;
}): ApplicationPorts["startup"] {
  const lifecycle = createLifecycle();
  function dispose() {
    lifecycle.dispose();
    sessionReads.invalidateInitialLoad();
    stopSynchronization();
    disposeViews();
    releaseViews();
  }
  function bind() {
    bindRetries();
    bindModelLogout();
    lifecycle.on(globalThis, "pagehide", (event: PageTransitionEvent) => {
      if (!event.persisted) dispose();
    });
    lifecycle.on(globalThis, "panda-force:logged-out", (event: CleanupEvent) => {
      sessionReads.invalidateInitialLoad();
      stopSynchronization();
      const cleanup = clearSessionCaches().finally(dispose);
      event.detail?.waitUntil(cleanup);
    });
    lifecycle.on(globalThis, "panda-force:before-login", saveComposerDraft);
  }

  return {
    ...sessionReads,
    boot: () => boot(lifecycle),
    bind,
    dispose,
  };
}
