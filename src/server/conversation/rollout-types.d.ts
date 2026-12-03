import type { NativeTurn } from "../../shared/data-contracts.js";
import type { ContentPart, TokenUsage } from "../../shared/engine/types.js";

export interface RolloutChange {
  type?: string;
  move_path?: string | null;
  unified_diff?: string;
  content?: string;
}

export interface RolloutPayload {
  type: string;
  info?: unknown;
  turn_id?: string;
  started_at?: number;
  completed_at?: number;
  id?: string;
  call_id?: string;
  client_id?: string;
  role?: string;
  phase?: string;
  name?: string;
  message?: string;
  input?: unknown;
  output?: unknown;
  content?: unknown;
  summary?: unknown;
  arguments?: unknown;
  local_images?: string[];
  images?: string[];
  changes?: Record<string, RolloutChange>;
  success?: boolean;
  status?: string;
  stderr?: string;
  stdout?: string;
}
export interface RolloutEvent {
  type: string;
  timestamp?: string;
  payload: RolloutPayload;
}

export type RolloutItem = NativeTurn["items"][number] & {
  status?: string;
  text?: string;
  phase?: string;
  summary?: string[];
  command?: string;
  aggregatedOutput?: string;
  exitCode?: number;
  content?: ContentPart[];
  steer?: boolean;
  clientId?: string;
  callId?: string;
  tool?: string;
  arguments?: unknown;
  questionSourceId?: string;
  questionUserSequence?: number;
  questionState?: string;
};

export type RolloutQuestion = Omit<RolloutItem, "id"> & { id?: string };

export interface RolloutTurn<Item extends RolloutQuestion = RolloutItem> extends Pick<NativeTurn, "id" | "status"> {
  items: Item[];
  itemsView?: string;
  startedAt?: number;
  completedAt?: number;
}

export interface RolloutState {
  active: boolean;
  turn: RolloutTurn | null;
  itemIndex: Map<string, number>;
  commandCalls: Map<string, string>;
  activeCommandId: string | null;
  userSequence: number;
  eventSequence: number;
  lastUserRecord: { source: string; key: string; sequence: number; timestamp: number } | null;
  patchSequence: number;
  questionTurns: Map<string, RolloutTurn<RolloutQuestion>>;
  lastEventAt: string | null;
  tokenUsage?: TokenUsage;
}
