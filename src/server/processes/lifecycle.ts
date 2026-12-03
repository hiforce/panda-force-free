import type { ChildProcess, ChildProcessWithoutNullStreams } from "node:child_process";

const shutdownGraceMs = 1500;

/** Signal a detached process group. Only the owner of the spawned child can call this on it. */
export function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): boolean {
  if (!child.pid || process.platform === "win32") return false;
  try {
    process.kill(-child.pid, signal);
    return true;
  } catch {
    return false;
  }
}

export function signalNativeProcess(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return;
  try {
    if (process.platform === "win32") child.kill(signal);
    else signalProcessGroup(child, signal);
  } catch {
    // The local child may already have exited.
  }
}

/** Track the pipes as well as the leader. A signalled leader may still have live descendants. */
export class OwnedProcessLifecycle {
  private readonly completion = Promise.withResolvers<void>();
  private closed = false;
  private interrupted = false;
  private escalation?: ReturnType<typeof setTimeout>;

  constructor(readonly child: ChildProcessWithoutNullStreams) {
    child.once("close", () => {
      this.closed = true;
      if (this.escalation) clearTimeout(this.escalation);
      this.completion.resolve();
    });
  }

  interrupt() {
    if (this.closed || this.interrupted) return;
    this.interrupted = true;
    signalNativeProcess(this.child, "SIGTERM");
    this.escalate();
  }

  closeInput() {
    if (!this.closed) {
      this.escalate().ref();
      if (!this.child.stdin.writableEnded) this.child.stdin.end();
    }
    return this.completion.promise;
  }

  private escalate() {
    this.escalation ??= setTimeout(() => {
      signalNativeProcess(this.child, "SIGKILL");
      this.completion.resolve();
    }, shutdownGraceMs).unref();
    return this.escalation;
  }
}
