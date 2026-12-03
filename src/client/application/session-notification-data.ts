import type {
  EngineItem,
  EngineTurn,
  RequestId,
  SessionSettings,
  SessionStatus,
  SessionSummary,
  TokenUsage,
} from "../../shared/engine/types.js";

/** Wire fields may be absent on older engine events or application notifications. */
export interface NativeSessionEvent extends Record<string, unknown> {
  threadId?: string;
  turnId?: string;
  turn?: EngineTurn;
  thread?: SessionSummary;
  item?: EngineItem;
  itemId?: string;
  status?: SessionStatus;
  threadSettings?: SessionSettings;
  settings?: SessionSettings;
  tokenUsage?: TokenUsage;
  pandaReceivedAt?: string;
  threadName?: string;
  name?: string;
  requestId?: RequestId;
  id?: RequestId;
  diff?: string;
  delta?: string;
  stdin?: string;
  changes?: EngineItem["changes"];
  summaryIndex?: number;
  contentIndex?: number;
}
