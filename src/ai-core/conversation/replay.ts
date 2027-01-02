import type { TimelineEvent, TimelineMessage, TimelineTypes } from "./events.js";

export interface ReplayRun {
  id: string;
  assistantMessageId: string;
  runtimeId: string;
  model: string | null;
  createdAt: number;
}

function partialMessage<T extends TimelineTypes>(
  event: Exclude<TimelineEvent<T>, { type: "message" }>,
  lastRun?: ReplayRun | null,
): TimelineMessage<T> {
  const latestAssistant = event.messageId === lastRun?.assistantMessageId;
  // A clipped tool status is not the run's assistant terminal result.
  const role =
    latestAssistant ||
    (event.type === "status" && event.messageRole === "assistant") ||
    (!event.activity && event.type === "text")
      ? "assistant"
      : "tool";
  return {
    id: event.messageId,
    seq: event.seq,
    role,
    ...(event.activity ? { activity: event.activity } : {}),
    runtimeId: latestAssistant ? lastRun!.runtimeId : (event.runtimeId ?? "earlier"),
    model: latestAssistant ? lastRun!.model : null,
    text: "",
    attachments: [],
    runId: latestAssistant ? lastRun!.id : (event.runId ?? `earlier:${event.messageId}`),
    status: "complete",
    createdAt: latestAssistant ? lastRun!.createdAt : 0,
  };
}
function splitReply<T extends TimelineTypes>(
  messages: Map<string, TimelineMessage<T>>,
  message: TimelineMessage<T>,
  event: Extract<TimelineEvent<T>, { type: "text" }>,
  commentary: () => T["activity"],
) {
  if (event.replyPart && message.replyPart !== event.replyPart) {
    if (message.text) {
      // Keep the run receipt on the final answer and give earlier public messages stable timeline IDs.
      const id = message.replyPart ?? message.id + ":initial";
      messages.set(id, {
        ...message,
        id,
        seq: message.replySeq ?? message.seq,
        role: "tool",
        activity: commentary(),
        status: "complete",
        attachments: [],
        replyPart: undefined,
      });
      message.text = "";
    }
    message.replyPart = event.replyPart;
  }
  if (!message.text) message.replySeq = event.seq;
}
/** Replay one ordered, authorized window for display. Unlike handoff, preserve earlier reply parts. */
export function replayMessages<T extends TimelineTypes>(
  events: readonly TimelineEvent<T>[],
  options: { partial: boolean; lastRun?: ReplayRun | null; commentary: () => T["activity"]; corrupt: () => Error },
): TimelineMessage<T>[] {
  const { partial, lastRun } = options;
  const messages = new Map<string, TimelineMessage<T>>();
  for (const event of events) {
    if (event.type === "message")
      messages.set(event.message.id, { ...event.message, attachments: [...event.message.attachments] });
    else {
      let message = messages.get(event.messageId);
      if (!message && partial) {
        message = partialMessage(event, lastRun);
        messages.set(event.messageId, message);
      }
      if (!message) throw options.corrupt();
      if (event.type === "text") {
        if (message.role === "assistant") splitReply(messages, message, event, options.commentary);
        message.text += event.text;
      } else {
        message.status = event.status;
        message.error = event.error;
        if (event.activity) message.activity = event.activity;
      }
    }
  }
  return [...messages.values()];
}
