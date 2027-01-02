import type { ReplyBuffer } from "../../ai-core/index.js";
import type {
  HarnessBinding,
  HarnessConversation,
  HarnessPermission,
  HarnessRun,
} from "../../shared/harness/contracts.js";
import type { StoredContextObservation } from "../../shared/harness/context-budget.js";
import type { TokenUsage } from "../../shared/engine/types.js";
import type {
  ConversationMemory,
  ConversationMemoryVisuals,
  MemoryOrganizationBoundary,
  MemoryRecall,
} from "../conversation-history/memory.js";
import type { ProjectSessionBinding } from "../conversation-history/session-membership.js";
import type {
  HarnessAgent,
  HarnessHistory,
  HarnessMetadata,
  HarnessNativeSession,
  HarnessPrompt,
  HarnessSourcePage,
} from "./ports.js";
import type { HarnessProgressRecord } from "./progress-history.js";
import type { HarnessPrincipal, HarnessRegistry } from "./registry.js";

export interface StoredBinding extends HarnessBinding {
  sharedCodex?: true;
  ephemeralHost?: true;
  memoryReferences?: MemoryRecall[];
  contextObservation?: StoredContextObservation;
}
export interface StoredRun extends HarnessRun {
  memoryOrganization?: MemoryOrganizationBoundary;
  memoryProjectId?: string;
  memoryUserSeq?: number;
}

export interface StoredConversation extends HarnessConversation {
  bindings: StoredBinding[];
  memorySafeThroughSeq?: number;
  permissions: HarnessPermission[];
  lastRunId?: string;
  lastCompletedRuntime?: { runtimeId: string; seq: number };
  tokenUsage?: TokenUsage;
  source?: { threadId: string; cursor: string };
  nativeImport?: true;
  nativeImportFingerprint?: string;
  creationRequest?: string;
}
export interface Execution extends ReplyBuffer {
  run: StoredRun;
  work: Promise<void> | null;
  agent: HarnessAgent | null;
  native: HarnessNativeSession | null;
  turnCapabilities?: import("../../shared/harness/contracts.js").HarnessCapabilities;
  flush: Promise<void>;
  timer: ReturnType<typeof setTimeout> | null;
  heartbeat: ReturnType<typeof setInterval> | null;
  cancelled: boolean;
  finishing?: boolean;
  steering?: Promise<unknown>;
  thinking: boolean;
  permissions: Map<string, string>;
  tools: Map<string, HarnessProgressRecord>;
}
export interface HarnessConversationOptions {
  metadata: HarnessMetadata;
  sharedCodex?: boolean;
  history: HarnessHistory;
  registry: HarnessRegistry;
  workspace(
    principal: HarnessPrincipal,
    input: { projectId: string | null; cwd?: string; preserveSourceDirectory?: boolean },
  ): Promise<string>;
  authorize(
    principal: HarnessPrincipal,
    conversation: HarnessConversation,
    listProjects?: Map<string, Promise<void>>,
  ): Promise<void>;
  bindProject?(projectId: string, session: ProjectSessionBinding): Promise<void>;
  attachments(
    principal: HarnessPrincipal,
    ids: readonly string[],
    conversation: HarnessConversation,
  ): Promise<HarnessPrompt["attachments"]>;
  memory?: ConversationMemory;
  memoryVisuals?: ConversationMemoryVisuals;
  instructions?(conversation: HarnessConversation): string | Promise<string>;
  now?: () => number;
  historyCommand?: readonly string[];
  sourcePage?(principal: HarnessPrincipal, threadId: string, cursor: string): Promise<HarnessSourcePage>;
}
export const key = (id: string) => `conversation:${id}`;
export const runKey = (id: string) => `run:${id}`;
export const validId = (id: string) => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
export const active = (run: HarnessRun) => ["prepared", "dispatching", "running"].includes(run.status);
