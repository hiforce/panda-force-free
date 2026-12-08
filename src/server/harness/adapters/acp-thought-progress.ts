import { randomUUID } from "node:crypto";
import type { HarnessAgentEvent } from "../ports.js";
import type { AcpEmit } from "./acp.js";

type Progress = Extract<HarnessAgentEvent, { type: "progress" }>;
type ThoughtBlock = {
  id: string;
  emit: AcpEmit;
  pending: string;
  timer?: ReturnType<typeof setTimeout>;
  writes: Promise<void>;
};

/** Stream the opted-in provider's display reasoning as bounded, ordinary Harness progress. */
export class AcpThoughtProgress {
  private block?: ThoughtBlock;

  get active() {
    return Boolean(this.block);
  }

  private publish(block: ThoughtBlock, status: Progress["status"], delta?: string) {
    const event: Progress = {
      type: "progress",
      id: block.id,
      activity: { kind: "reasoning" },
      status,
      ...(delta ? { delta } : {}),
    };
    block.writes = block.writes.then(() => block.emit(event));
    // Timer-driven updates are observed again by the next flush/settlement.
    void block.writes.catch(() => {});
    return block.writes;
  }

  private flush(block: ThoughtBlock) {
    clearTimeout(block.timer);
    block.timer = undefined;
    const delta = block.pending;
    block.pending = "";
    return delta ? this.publish(block, "running", delta) : block.writes;
  }

  async append(text: string, emit: AcpEmit) {
    if (!this.block) {
      const block = { id: randomUUID(), emit, pending: "", writes: Promise.resolve() };
      this.block = block;
      await this.publish(block, "running", text);
      return;
    }
    const block = this.block;
    block.pending += text;
    if (Buffer.byteLength(block.pending) >= 8192) await this.flush(block);
    else if (!block.timer)
      block.timer = setTimeout(() => {
        void this.flush(block).catch(() => {});
      }, 100);
  }

  async finish(status: "complete" | "error") {
    const block = this.block;
    if (!block) return;
    this.block = undefined;
    clearTimeout(block.timer);
    block.timer = undefined;
    // A final delta and the completed status are committed together, after earlier batches.
    const delta = block.pending;
    block.pending = "";
    await this.publish(block, status, delta);
  }
}
