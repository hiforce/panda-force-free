import type { AttachmentRef } from "../attachments/upload.js";

/** Minimum event shape for model context. It can also describe imported history. */
export interface HistoryMessage<A = unknown> {
  id: string;
  seq: number;
  runId: string;
  runtimeId: string;
  role: "user" | "assistant" | "tool";
  status: "running" | "complete" | "cancelled" | "error" | "uncertain";
  createdAt: number;
  sourceTimestampKnown?: boolean;
  text: string;
  replyPart?: string;
  activity?: A;
  attachments: readonly { id: string; name: string; kind: string }[];
}
export type HistoryEvent<A = unknown, M extends HistoryMessage<A> = HistoryMessage<A>, E extends string = string> = (
  | { type: "message"; seq: number; message: M }
  | { type: "text"; seq: number; messageId: string; text: string; replyPart?: string; activity?: A }
  | {
      type: "status";
      seq: number;
      messageId: string;
      status: HistoryMessage["status"];
      messageRole?: "assistant" | "tool";
      error?: E;
      activity?: A;
    }
) & { runtimeId?: string; runId?: string };

/** These product-specific payloads are internal. No event is a public wire response. */
export interface TimelineTypes {
  activity: unknown;
  attachment: AttachmentRef;
  error: string;
  toolKind: string;
}
export interface TimelineMessage<T extends TimelineTypes> extends HistoryMessage<T["activity"]> {
  clientId?: string;
  steered?: true;
  replySeq?: number;
  model: string | null;
  error?: T["error"];
  toolKind?: T["toolKind"];
  attachments: T["attachment"][];
}
export type TimelineEvent<T extends TimelineTypes> = HistoryEvent<T["activity"], TimelineMessage<T>, T["error"]>;
export type TurnStatus = "prepared" | "dispatching" | HistoryMessage["status"];
export interface TurnReceipt<E extends string> {
  id: string;
  status: TurnStatus;
  thinking?: boolean;
  createdAt: number;
  updatedAt: number;
  error?: E;
}
