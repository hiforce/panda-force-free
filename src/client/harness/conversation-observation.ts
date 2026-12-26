import type { harnessPresentation } from "../../shared/harness/presentation.js";
import type { HarnessSnapshot } from "./api.js";

interface ObservationPorts {
  currentId(): string | null;
  visible(): boolean;
  read(id: string): Promise<HarnessSnapshot>;
  present(snapshot: HarnessSnapshot): ReturnType<typeof harnessPresentation>;
  emit(message: unknown): void;
  sync(): void;
  render(snapshot: HarnessSnapshot): void;
  report(error: unknown): void;
  recovered?(): void;
}

function notify(ports: ObservationPorts, method: string, params: object) {
  ports.emit({ type: "engine/notification", payload: { method, params } });
}

/** One foreground poll owns its timer, projection and view epoch. */
export function createHarnessObservation(ports: ObservationPorts) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let epoch = 0;
  let stopped = false;
  let lastSignature = "";
  let lastTitle = "";
  let failedReads = 0;
  let failedId = "";

  function publish(id: string, snapshot: HarnessSnapshot, current: () => boolean) {
    const thread = ports.present(snapshot);
    const { id: threadId, name, tokenUsage } = thread;
    if (tokenUsage) notify(ports, "thread/tokenUsage/updated", { threadId, tokenUsage });
    if (!current()) return;
    if (name && `${id}:${name}` !== lastTitle) {
      lastTitle = `${id}:${name}`;
      notify(ports, "thread/name/updated", { threadId, threadName: name });
    }
    if (!current()) return;
    const turn = thread.turns.at(-1);
    if (turn) notify(ports, turn.status === "inProgress" ? "turn/started" : "turn/completed", { threadId, turn });
    if (turn?.status === "inProgress") {
      for (const item of turn.items) {
        if (!current()) return;
        notify(ports, item.status && item.status !== "inProgress" ? "item/completed" : "item/started", {
          threadId,
          turnId: turn.id,
          item,
        });
      }
    }
    if (current()) ports.sync();
  }

  function accept(id: string, snapshot: HarnessSnapshot) {
    const showing = () => !stopped && ports.currentId() === id;
    if (!showing() || !ports.visible()) return;
    failedReads = 0;
    failedId = "";
    ports.recovered?.();
    const signature = `${id}:${snapshot.cursor}:${snapshot.canSteer === true}`;
    if (signature !== lastSignature) {
      // Handlers can update the active thread in place while applying this batch.
      publish(id, snapshot, showing);
      if (showing()) lastSignature = signature;
    }
    if (showing()) ports.render(snapshot);
  }
  async function poll() {
    if (stopped) return;
    const id = ports.currentId();
    const generation = epoch;
    const showing = () => !stopped && ports.currentId() === id;
    const current = () => showing() && epoch === generation;
    try {
      if (!id || !ports.visible()) return;
      const snapshot = await ports.read(id);
      if (!current()) return;
      accept(id, snapshot);
    } catch (error) {
      if (current()) {
        if (failedId !== id) {
          failedId = id ?? "";
          failedReads = 0;
        }
        // A transient read error is not evidence that the native turn failed.
        if (++failedReads >= 2) ports.report(error);
      }
    } finally {
      if (!stopped) timer = setTimeout(() => void poll(), 1000);
    }
  }

  return {
    accept,
    start: poll,
    invalidate() {
      epoch++;
      if (failedId && failedId !== ports.currentId()) {
        failedId = "";
        failedReads = 0;
        ports.recovered?.();
      }
    },
    refreshPresentation() {
      lastSignature = "";
    },
    dispose() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
