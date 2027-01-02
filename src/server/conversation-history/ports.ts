import type { HistoryQuery } from "../../shared/data-contracts.js";
import type {
  HarnessHistoryQuery,
  HarnessHistoryPage,
  HarnessHistoryEvent,
  HarnessMessage,
} from "../../shared/harness/contracts.js";

export interface ConversationHistory {
  reference(
    owner: string,
    conversationId: string,
    committedBytes: number,
  ): Promise<{
    uri: string;
    path: string;
    indexPath: string;
    committedBytes: number;
    format: string;
    timestampField: string;
    sequenceField: string;
    readOnly: true;
  }>;
  queryTime(
    owner: string,
    conversationId: string,
    committedBytes: number,
    input: HarnessHistoryQuery,
  ): Promise<HarnessHistoryPage>;
  window(
    owner: string,
    conversationId: string,
    committedBytes: number,
    options?: { beforeBytes?: number; maxBytes?: number },
  ): Promise<{ events: HarnessHistoryEvent[]; startBytes: number; truncated: boolean }>;
  scanUserMessages(
    owner: string,
    conversationId: string,
    committedBytes: number,
    afterBytes: number,
    maxMessages?: 1 | 2 | 4 | 8,
  ): Promise<{ messages: Array<{ message: HarnessMessage; throughBytes: number }>; nextBytes: number }>;
  messageAt(
    owner: string,
    conversationId: string,
    committedBytes: number,
    location: { messageId: string; recordedAt: number; throughBytes?: number },
  ): Promise<HarnessMessage | null>;
  read(owner: string, conversationId: string, committedBytes: number): Promise<HarnessHistoryEvent[]>;
  append(
    owner: string,
    conversationId: string,
    committedBytes: number,
    events: readonly HarnessHistoryEvent[],
  ): Promise<number>;
}

export interface ImageEvidence {
  mimeType: "image/png" | "image/jpeg";
  base64: string;
}
/** Native protocols terminate at these ports; application history never stores vendor RPC envelopes. */

export interface SessionMetadata {
  id: string;
  cwd?: string;
  path?: string;
}
export interface SessionObservation {
  isCurrent(): boolean;
  recordPaths(result: unknown, method?: string): void;
  recordReview(method: string, params: { threadId?: string }, result: unknown): void;
}

export interface SessionHistory {
  readCompletedTurns?(
    threadId: string,
    since: number,
  ): Promise<Array<{ id: string; startedAt: number; items: unknown[] }>>;
  getThreadMetadata(threadId: string): Promise<SessionMetadata>;
  readConversationHistory(params: HistoryQuery): Promise<unknown>;
  readBrowserThread(params: HistoryQuery & { includeTurns?: boolean }): Promise<unknown>;
  readBrowserTurns(params: HistoryQuery & { itemsView?: string; sortDirection?: string }): Promise<unknown>;
  readLiveThread(threadId: unknown): Promise<unknown>;
  readComposerHistory(options?: {
    includeSession?: (id: string) => Promise<boolean>;
  }): Promise<Array<{ text: string }>>;
  readComposerHistoryPage(options?: {
    cursor?: string;
    limit?: number;
    includeSession?: (id: string) => Promise<boolean>;
  }): Promise<{ entries: Array<{ text: string }>; nextCursor: string | null }>;
  subscribeSharedThread(threadId: string, confirmLoaded?: () => Promise<boolean>, signal?: AbortSignal): Promise<void>;
  recordThreadStatus(threadId: string, status: unknown): void;
  recordFileChangeDiff(params: { threadId?: unknown; turnId?: unknown; changes?: unknown }): void;
  observeNativeThreadState(): SessionObservation;
  invalidateHistory(threadId: string): void;
  clearHistory(): void;
  dropSubscription(threadId: string): void;
  markSubscribed(threadId: string): void;
  clearSubscriptions(): void;
}
