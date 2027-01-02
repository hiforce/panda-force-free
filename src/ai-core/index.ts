export { utf8ByteLength } from "./internal/utf8.js";

export { memoryMatcher, wordMatcher } from "./memory/matcher.js";

export {
  personaInstructions,
  type VoiceKey,
  type VoicePack,
  type Delivery,
  type Persona,
} from "./persona/expression.js";
export {
  CONSERVATIVE_CONTEXT_TOKENS,
  DEFAULT_MAX_PROMPT_BYTES,
  DEFAULT_IMAGE_TOKENS,
  MAX_IMAGE_TOKENS,
  estimateTextTokens,
  estimateVisualTokens,
  evaluatePromptBudget,
  type ContextBudgetSource,
  type HarnessModelContextPolicy,
  type HarnessContextPolicy,
  type ContextOccupancyObservation,
  type StoredContextObservation,
  type ContextSessionIdentity,
  type VisualBudgetInput,
  type ModelContextBudget,
  type PromptBudgetEvaluation,
  resolveContextBudget,
  type ContextBudgetInput,
} from "./context/budget.js";
export type { ContextUsage, ProviderUsageReceipt } from "./usage/contracts.js";
export { buildHandoff, type HistoryWindow, type Handoff } from "./conversation/history.js";
export { createEvidencePrompt } from "./context/evidence.js";
export { appendReplyDelta, type TextDelta, type ReplyBuffer } from "./harness/stream.js";
export { memoryPriority, rankMemories, type MemoryPriorityInput } from "./memory/priority.js";
export { groupMemoryTopics, type TopicFact } from "./memory/topics.js";
export { deliverSteering, type SteeringReceipt, type SteeringConflict } from "./harness/steering.js";
export type { AgentEvent } from "./harness/events.js";
export { runMemoryTurn } from "./harness/memory-turn.js";
export {
  DEFAULT_ATTACHMENT_BYTES,
  DEFAULT_COMPOSER_ATTACHMENTS,
  uploadSizeIssue,
  isReadyAttachment,
  isComposerBatch,
  distinctMaterialRefs,
  type AttachmentRef,
  type InputAttachment,
} from "./attachments/upload.js";
export {
  orderedPromptParts,
  type PromptPart,
  validAttachmentIds,
  supportsImageInput,
  supportsAttachments,
  imageBudgetInputs,
  attachmentMetadata,
} from "./attachments/input.js";
export { recentMaterials, materialTextPage } from "./attachments/materials.js";
export type {
  HistoryEvent,
  HistoryMessage,
  TimelineTypes,
  TimelineMessage,
  TimelineEvent,
  TurnReceipt,
  TurnStatus,
} from "./conversation/events.js";
export { replayMessages, type ReplayRun } from "./conversation/replay.js";
export { recordProgress, type ActivityProgress, type ProgressRecord } from "./harness/progress.js";
export {
  projectTimeline,
  type TimelineState,
  type TimelineEntry,
  type TimelineItem,
  type TimelineTurn,
} from "./conversation/timeline.js";
export {
  modelPath,
  sendModelRequest,
  type ModelTransport,
  type ModelProtocol,
  type ModelCall,
} from "./harness/model/request.js";
export { modelDecoder, ProviderFailure } from "./harness/model/decoder.js";
export {
  memoryCandidates,
  reviewExcerpt,
  type Candidate,
  type PersonChoice,
  type CandidatePolicy,
} from "./memory/candidates.js";

export { memoryCredentialPattern, memoryControlPattern } from "./memory/candidates.js";
export { memoryQuery, memoryViews, type MemoryView, completedHandoff } from "./harness/recall.js";
export {
  memoryKey,
  citationSource,
  evidenceOffset,
  groupEvidence,
  projectEvidence,
  organizationPrinciples,
  organizationIdentity,
  organizationPersonalFacts,
  organizationKey,
  organizationSupport,
} from "./memory/organization.js";
export { consolidationWindow } from "./memory/consolidation.js";

export { compilePlan, defaultDialoguePlan, type DialoguePlan } from "./harness/dialogue-plan.js";

export { turnProtocol, lookupLimit } from "./harness/dialogue-plan.js";
export {
  modelCapabilities,
  supportsMedia,
  type ModelCapabilities,
  type Modality,
} from "./harness/model/capabilities.js";
export {
  extensionRegistry,
  type Extension,
  type ExecutionOptions,
  type ExecutionJournal,
  type ExecutionTrace,
  type ExecutionStatus,
  type ToolResult,
} from "./harness/execution.js";
export { dialogueIdentity } from "./persona/expression.js";
export { verifiedWindow, type ContinuityStore, type ContinuityStamp } from "./conversation/continuity.js";
export {
  scopedMemory,
  type MemoryScope,
  type MemoryPolicy,
  type MemorySource,
  type MemoryWriter,
  type MemoryConsolidator,
  type MemoryEvidence,
} from "./memory/scope.js";

export { chatBody, responsesBody, type ModelRequestSpec } from "./harness/model/body.js";
export { validMarker, lookupPrefix, unsafe as unsafeControl } from "./harness/control.js";
export { numberedEvidence, readUsed, documentPassages, type AppendEvidence } from "./harness/answer-evidence.js";
export { replyHeader, replyStart, replyText, historyAnswer } from "./harness/reply-text.js";
export { validDocumentText } from "./harness/document.js";

export { checkedRuleMap, checkedTemplateField } from "./persona/rules.js";
export { narrowTopicKeys } from "./harness/recall.js";
export { safeExchanges, type DialoguePair } from "./harness/reply-text.js";
