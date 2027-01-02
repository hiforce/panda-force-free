import { utf8ByteLength } from "../internal/utf8.js";

export interface ReplyBuffer {
  pending: string;
  replyPart?: { key: string; id: string };
}
export interface TextDelta {
  type: "text";
  text: string;
  messageId?: string;
}

/** One buffer per serialized run. The adapter owns timers, durable writes and cancellation. */
export async function appendReplyDelta(
  state: ReplyBuffer,
  event: TextDelta,
  port: { flush(): Promise<void>; newId(): string; schedule(delayMs: number): void },
) {
  if (!event.text) return;
  if (event.messageId && state.replyPart?.key !== event.messageId) {
    await port.flush();
    state.replyPart = { key: event.messageId, id: port.newId() };
  }
  state.pending += event.text;
  if (utf8ByteLength(state.pending) >= 16384) await port.flush();
  else port.schedule(100);
}
