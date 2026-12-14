import type { HarnessConversation } from "../../shared/harness/contracts.js";
import type {
  MemoryEntry,
  MemoryImagePreview,
  MemoryPolicy,
  MemorySourcePolicy,
} from "../../shared/project-memory/contracts.js";
import type { MemoryMaterialHit } from "../../shared/project-memory/materials.js";
import type { RecordTransaction } from "../storage-records/contracts.js";
import type { ProjectSessionCheckpoint } from "./session-membership.js";
import type { ImageEvidence } from "./ports.js";

export interface ConversationPrincipal {
  owner: string;
  administrator: boolean;
}

export type MemoryConversation = Pick<
  HarnessConversation,
  "id" | "owner" | "projectId" | "revision" | "cwd" | "archivedAt" | "historyBytes" | "lastSeq"
> &
  Partial<Pick<HarnessConversation, "title" | "activeRunId" | "memoryPrivate">> & { nativeId?: string };

export type MemoryConversationScope = MemoryConversation & {
  projectId: string;
  checkpoint: ProjectSessionCheckpoint | null;
};

export interface MemoryOrganizationBoundary {
  owner: string;
  projectId: string;
  conversationId: string;
  fromBytes: number;
  sourceRevision: number;
  policyRevision: number;
  generation: number;
}

export interface MemoryRecall {
  id: string;
  version: string;
  sources: MemoryEntry["sources"];
  packages?: string[];
  manual?: string[];
  team?: true;
  projectId?: string;
  event?: MemoryEntry["event"];
  material?: Omit<MemoryMaterialHit, "excerpt">;
  visual?: true;
}

export interface MemoryReceipt {
  runId: string;
  nativeSessionId: string;
  status: "possible" | "sent" | "indexUnavailable";
  references: MemoryRecall[];
}

export interface MemorySearchSnapshot {
  hits: Map<string, string>;
  available: boolean;
  salt?: string;
}

export interface MemoryCandidates extends Omit<MemorySearchSnapshot, "hits"> {
  projectId: string;
  hits: ReadonlyMap<string, string>;
  materials?: MemorySearchSnapshot;
  associations?: MemorySearchSnapshot;
}

type MaterialRecallHit = MemoryMaterialHit & { id: string; version: string };
type RecalledEntry = MemoryEntry & { core?: true; projectId: string; preview?: MemoryImagePreview };

/** Read and write capabilities shared with the turn transaction. The caller retains dispatch and history ownership. */
export interface ConversationMemory {
  sources: {
    recallScope(conversation: MemoryConversation): Promise<MemoryConversationScope | null>;
    source(id: string): Promise<Pick<MemorySourcePolicy, "write" | "recall">>;
    acceptsTurn(id: string, seq: number, tx?: RecordTransaction): Promise<boolean>;
    retainSourceOnDelete(tx: RecordTransaction, conversation: MemoryConversation): Promise<void>;
  };
  policies: {
    policy(owner: string, projectId: string): Promise<Pick<MemoryPolicy, "write" | "recall">>;
  };
  retrieval: {
    prepareRecall(conversation: MemoryConversation, text: string): Promise<MemoryCandidates | undefined>;
    recall(
      tx: RecordTransaction,
      conversation: MemoryConversation,
      text: string,
      existing: readonly MemoryRecall[],
      candidates?: MemoryCandidates,
      precedingUserMessages?: readonly string[],
    ): Promise<RecalledEntry[]>;
    recallMaterials(
      conversation: MemoryConversation,
      text: string,
      existing: readonly MemoryRecall[],
      candidates?: MemoryCandidates,
      tx?: RecordTransaction,
    ): Promise<MaterialRecallHit[]>;
  };
  archives: {
    archiveMaterial(
      owner: string,
      project: string,
      packageId: string,
      id: string,
      digest: string,
      name: string,
    ): Promise<{ checksum: string }>;
  };
  receipts: {
    bindingIsCurrent(
      conversation: MemoryConversation,
      references: readonly MemoryRecall[],
      tx?: RecordTransaction,
    ): Promise<boolean>;
    recordRecall(tx: RecordTransaction, conversation: MemoryConversation, receipt: MemoryReceipt): Promise<void>;
    confirmRecall(tx: RecordTransaction, conversation: MemoryConversation, runId: string): Promise<void>;
  };
  organization: {
    organizationBoundary(
      tx: RecordTransaction,
      conversation: MemoryConversationScope,
      seq: number,
    ): Promise<MemoryOrganizationBoundary | undefined>;
    queue: {
      enqueue(
        tx: RecordTransaction,
        boundary: MemoryOrganizationBoundary,
        throughBytes: number,
        seq: number,
      ): Promise<void>;
    };
  };
  sourceChanges: {
    assertRemovalImpact(tx: RecordTransaction, conversation: MemoryConversation, token?: string): Promise<void>;
  };
  wake(): void;
}

export interface ConversationMemoryVisuals {
  prepare(
    owner: string,
    project: string,
    hits: readonly MaterialRecallHit[],
    verify: (hit: MaterialRecallHit) => Promise<{ checksum: string }>,
  ): Promise<ReadonlyMap<string, { version: string; image: ImageEvidence }>>;
}

export type OwnedMemoryConversation = (
  principal: ConversationPrincipal,
  id: string,
  tx?: RecordTransaction,
  includeDeleted?: boolean,
) => Promise<MemoryConversation>;
