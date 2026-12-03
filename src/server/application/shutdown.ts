import { closeApplicationStorage, drainApplicationBackground } from "./lifecycle.js";

export interface ShutdownPorts {
  stopAdmission(): void;
  drainConversations(): Promise<unknown>;
  background: Parameters<typeof drainApplicationBackground>[0];
  storage: Parameters<typeof closeApplicationStorage>[0];
  engine: {
    cancelRestart(): void;
    rejectPending(error: Error): void;
    stop(signal?: "SIGTERM" | "SIGKILL"): unknown;
    fullyStopped(): boolean;
  };
  closeConnections(): void;
  activeRequests(): number;
  server: {
    close(done: () => void): unknown;
    closeAllConnections?(): void;
  };
}

/** Hold the shutdown state across HTTP, the native engine, and both storage lifetimes. */
export function createApplicationShutdown(exit: (code: number) => void = (code) => process.exit(code)) {
  let ports: ShutdownPorts | undefined;
  let shuttingDown = false;
  let exitCode = 0;
  let httpClosed = false;
  let backgroundStopped = false;
  let finishing = false;
  let forceExit: ReturnType<typeof setTimeout> | undefined;

  function finish(code: number) {
    clearTimeout(forceExit);
    exit(code);
  }

  function check() {
    if (
      !ports ||
      !shuttingDown ||
      !httpClosed ||
      !backgroundStopped ||
      ports.activeRequests() !== 0 ||
      !ports.engine.fullyStopped() ||
      finishing
    )
      return;
    finishing = true;
    void closeApplicationStorage(ports.storage)
      .then(() => finish(exitCode))
      .catch((error: unknown) => {
        console.warn("[PandaForce] Shutdown could not complete", error instanceof Error ? error.name : "unknown");
        finish(1);
      });
  }

  function stop() {
    if (!ports || shuttingDown) return;
    const runtime = ports;
    runtime.stopAdmission();
    shuttingDown = true;
    const conversations = runtime.drainConversations();
    void Promise.all([conversations, drainApplicationBackground(runtime.background)])
      .then(() => {
        backgroundStopped = true;
        check();
      })
      .catch((error: unknown) => {
        exitCode = 1;
        console.error("[PandaForce] Background shutdown failed", error instanceof Error ? error.name : "Error");
      });

    runtime.engine.cancelRestart();
    runtime.engine.rejectPending(new Error("PandaForce is shutting down"));
    runtime.closeConnections();
    runtime.engine.stop();
    runtime.server.close(() => {
      httpClosed = true;
      check();
    });
    runtime.server.closeAllConnections?.();
    forceExit = setTimeout(() => {
      runtime.engine.stop("SIGKILL");
      finish(exitCode);
    }, 5000);
    forceExit.unref();
  }

  return {
    configure(runtime: ShutdownPorts) {
      ports = runtime;
    },
    restart() {
      exitCode = 75;
      stop();
    },
    stopping: () => shuttingDown,
    stop,
    check,
  };
}
