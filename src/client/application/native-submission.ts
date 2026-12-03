import type { DataView } from "../../shared/data-view.js";
import type { NativeInput, ComposerAttachment } from "../../shared/data-contracts.js";
import type { CreationSkillSelection } from "../../shared/creation/contracts.js";
import type { EngineItem, PermissionPolicy, SessionSummary } from "../../shared/engine/types.js";
import { restoreComposerInput } from "./input-recovery.js";
import { deliveryIsUncertain, submissionFailureNotice } from "./input-errors.js";
import { steerOrStart, type TurnInputReceipt } from "./turn-input.js";
import { prepareSessionSkillInput } from "../composer/session-skills-api.js";
import type { FeatureOptions } from "./ports.js";
import type { DeliveryPort, SubmissionPort } from "../contracts/features.js";
import type { ComposerDraft } from "../contracts/repositories.js";

type NativeSubmissionPorts = FeatureOptions<
  "selection" | "viewUpdates" | "mutations" | "state" | "t" | "$",
  | "transport"
  | "delivery"
  | "suggestions"
  | "models"
  | "composer"
  | "uploads"
  | "notices"
  | "synchronization"
  | "inputSessions",
  "submission"
>;

interface NativeInputIntent {
  input: HTMLTextAreaElement;
  text: string;
  attachments: readonly DataView<ComposerAttachment>[];
  skillSelections: readonly CreationSkillSelection[];
  content: NativeInput[];
  turnId: string;
  thread: DataView<SessionSummary> | null;
  owner: string;
  generation: number;
  questionAnswer: boolean;
}

interface NativeSubmissionAttempt {
  thread: DataView<SessionSummary> | null;
  optimisticId: string | null;
  sent: boolean;
  dispatchStarted: boolean;
  deliveryUncertain: boolean;
}

interface OptimisticInput extends EngineItem {
  content: NativeInput[];
  excludedTurns: string[];
  owner: string;
  turnId: string;
}

interface StartTurnOptions {
  model: string;
  effort: string;
  cwd: string;
  threadPolicy: PermissionPolicy;
  turnPolicy: PermissionPolicy;
  projectId: string | null;
  confirmModel(destination: string): (() => void) | null;
}

type InputResult = ReturnType<SubmissionPort["submitPrompt"]>;

function acknowledgeInput(delivery: DeliveryPort, pending: OptimisticInput, result: TurnInputReceipt | undefined) {
  if (result?.turn?.id) pending.turnId = result.turn.id;
  delivery.setPendingMessageDelivery(pending.id, "sent");
}

/** Owns one optimistic send from draft snapshot to a confirmed or uncertain native result. */
export async function submitNativeInput(options: NativeSubmissionPorts, intent: NativeInputIntent): InputResult {
  const { $, state, selection, deliveryPort, modelsPort, transportPort, viewUpdates, t } = options;
  const { thread, owner, turnId, generation, content, questionAnswer, skillSelections } = intent;
  const token = Symbol();
  const attempt: NativeSubmissionAttempt = {
    thread,
    optimisticId: null,
    sent: false,
    dispatchStarted: false,
    deliveryUncertain: false,
  };
  const isCurrent = () => generation === selection.current && state.active?.id === attempt.thread?.id;
  deliveryPort.lock(owner, token);
  const draft: ComposerDraft = {
    text: intent.text,
    mentions: questionAnswer ? [] : state.composerMentions,
    attachments: intent.attachments,
    skills: skillSelections,
  };
  const model = state.selectedModel;
  const effort = $("#effortSelect").value;
  const cwd = thread?.cwd || ($("#projectPath").textContent ?? "").replace(/^~/, state.config.home);
  const start = {
    model,
    effort,
    cwd,
    threadPolicy: modelsPort.permissionThreadPolicy(),
    turnPolicy: modelsPort.permissionTurnPolicy(cwd),
    projectId: state.newSessionProjectId,
    confirmModel: modelsPort.captureTurnModelReceipt(thread?.id, { model, effort }),
  };
  try {
    if (turnId && !content.length) {
      if (thread) await transportPort.rpc("turn/interrupt", { threadId: thread.id, turnId });
      return;
    }
    const id = deliveryPort.nextMessageId("local");
    attempt.optimisticId = id;
    const optimistic = pendingInputRecord(intent, state, id, token);
    showPendingInput(options, intent, draft, optimistic);
    const preparedContent = questionAnswer
      ? content
      : await prepareSessionSkillInput(content, skillSelections, thread?.id || owner, t);
    optimistic.content = preparedContent;
    if (isCurrent()) viewUpdates.request("item", { item: optimistic, turnId: optimistic.turnId });
    await dispatchPreparedInput(options, { intent, attempt, optimistic, preparedContent, token, start, isCurrent });
    return { sent: true };
  } catch (error) {
    return recoverInputFailure(options, intent, attempt, draft, isCurrent, error);
  } finally {
    deliveryPort.releasePromptSubmission(token);
    const { optimisticId, sent, dispatchStarted } = attempt;
    if (optimisticId && !sent && !dispatchStarted) deliveryPort.setPendingMessageDelivery(optimisticId, "failed");
    preserveDraftAfterSwitch(options, intent, attempt, draft, isCurrent);
  }
}

function pendingInputRecord(
  intent: NativeInputIntent,
  state: NativeSubmissionPorts["state"],
  id: string,
  token: symbol,
): OptimisticInput {
  const { content, owner, turnId, thread } = intent;
  return {
    id,
    type: "userMessage",
    content,
    owner,
    submissionToken: token,
    turnId: turnId || "optimistic",
    steer: Boolean(turnId),
    excludedItems: [...state.items.keys()],
    delivery: "sending",
    excludedTurns: [...(thread?.turns || []).map((turn) => turn.id), ...state.turns.keys()].filter(
      (id) => id !== turnId,
    ),
  };
}

function showPendingInput(
  { deliveryPort, viewUpdates, composerPort, mutations, uploadsPort, suggestionsPort }: NativeSubmissionPorts,
  { input, questionAnswer }: NativeInputIntent,
  { text, mentions, attachments }: ComposerDraft,
  pending: OptimisticInput,
) {
  deliveryPort.track(pending);
  viewUpdates.request("item", { item: pending, turnId: pending.turnId });
  composerPort.composerHistory.record({ text, mentions, attachments });
  if (!questionAnswer) {
    input.value = "";
    mutations.set("composerMentions", []);
    mutations.set("composerAttachments", []);
    uploadsPort.renderComposerAttachments();
    suggestionsPort.renderContextTray();
    viewUpdates.request("composerLayout");
  }
}

async function dispatchPreparedInput(
  options: NativeSubmissionPorts,
  {
    intent,
    attempt,
    optimistic,
    preparedContent,
    token,
    start,
    isCurrent,
  }: {
    intent: NativeInputIntent;
    attempt: NativeSubmissionAttempt;
    optimistic: OptimisticInput;
    preparedContent: NativeInput[];
    token: symbol;
    start: StartTurnOptions;
    isCurrent(): boolean;
  },
) {
  const { $, state, inputSessionsPort, transportPort, deliveryPort, composerPort, modelsPort, synchronizationPort } =
    options;
  const { turnId, generation, questionAnswer, skillSelections } = intent;
  const { thread } = attempt;
  const { model, effort } = start;
  const id = optimistic.id;
  const remember = (destination: string) =>
    deliveryPort.trackTurnStart(id, destination, start.confirmModel(destination));
  if (turnId && thread) {
    const result = await steerOrStart({
      rpc: (method, params) => transportPort.rpc(method, params),
      resume: (selected) => inputSessionsPort.resumeActiveThread(selected),
      thread,
      turnId,
      input: preparedContent,
      clientUserMessageId: id,
      startOptions: { model, effort, cwd: start.cwd, ...start.turnPolicy },
      onDispatch: (value: boolean) => {
        attempt.dispatchStarted = value;
      },
      onNoActiveTurn: () => {
        if (state.active?.id === thread.id && composerPort.activeTurnId() === turnId) composerPort.setActiveTurnId("");
        optimistic.turnId = "optimistic";
        optimistic.steer = false;
        optimistic.excludedTurns.push(turnId);
        const node = state.active?.id === thread.id ? state.items.get(id) : null;
        if (node) {
          delete node.dataset.steer;
          node.dataset.userTurnId = "optimistic";
          $("#conversation").append(node);
        }
        remember(thread.id);
      },
    });
    attempt.sent = true;
    acknowledgeInput(deliveryPort, optimistic, result);
    deliveryPort.settleTurnStart(id, thread.id);
    if (isCurrent()) {
      if (!questionAnswer) composerPort.clearComposerDraft(thread.id, skillSelections);
      synchronizationPort.scheduleActiveThreadSync(0);
    }
    return;
  }
  const destination = await inputSessionsPort.prepareInputSession({
    thread,
    cwd: start.cwd,
    model,
    policy: start.threadPolicy,
    projectId: start.projectId,
    generation,
    pending: optimistic,
    token,
    resumeExisting: false,
    onCreated: (created) => {
      attempt.thread = created;
    },
  });
  attempt.thread = destination;
  attempt.dispatchStarted = true;
  const cwd = destination.cwd || start.cwd;
  const policy = modelsPort.permissionTurnPolicy(cwd);
  remember(destination.id);
  const result = await transportPort.rpc("turn/start", {
    threadId: destination.id,
    ...(destination.canAcceptDirectInput !== true ? { pandaPrepareInput: true } : {}),
    input: preparedContent,
    clientUserMessageId: id,
    model,
    effort,
    cwd,
    ...policy,
  });
  attempt.sent = true;
  acknowledgeInput(deliveryPort, optimistic, result);
  if (!questionAnswer) composerPort.clearComposerDraft(destination.id, skillSelections);
  deliveryPort.settleTurnStart(id, destination.id);
}

function recoverInputFailure(
  options: NativeSubmissionPorts,
  { questionAnswer, input }: NativeInputIntent,
  attempt: NativeSubmissionAttempt,
  draft: ComposerDraft,
  isCurrent: () => boolean,
  error: unknown,
): Awaited<InputResult> {
  const {
    state,
    deliveryPort,
    synchronizationPort,
    mutations,
    uploadsPort,
    suggestionsPort,
    viewUpdates,
    noticesPort,
    t,
  } = options;
  const { thread, optimisticId } = attempt;
  const uncertain = deliveryIsUncertain(error, attempt.dispatchStarted);
  if (!uncertain && thread && optimisticId) deliveryPort.settleTurnStart(optimisticId, thread.id, false);
  // An echoed item is stronger evidence than a lost acknowledgement.
  if (optimisticId && !deliveryPort.hasMessage(optimisticId)) {
    attempt.sent = true;
    return { sent: true };
  }
  attempt.deliveryUncertain = uncertain;
  deliveryPort.setPendingMessageDelivery(optimisticId || "", uncertain ? "unconfirmed" : "failed");
  if (isCurrent()) {
    if (uncertain) synchronizationPort.scheduleActiveThreadSync(0);
    if (!questionAnswer && !uncertain && !input.value && !state.composerAttachments.length)
      restoreComposerInput(draft, { input, mutations, uploadsPort, suggestionsPort, viewUpdates });
    const notice = submissionFailureNotice(error, uncertain, optimisticId, t);
    if (notice) noticesPort.addPersistentError(notice.message, { key: notice.key });
  }
  if (questionAnswer) {
    if (uncertain) return { deliveryUncertain: true };
    throw error;
  }
}

function preserveDraftAfterSwitch(
  { state, composerPort, suggestionsPort }: NativeSubmissionPorts,
  { questionAnswer, content, input }: NativeInputIntent,
  { thread, sent, deliveryUncertain }: NativeSubmissionAttempt,
  draft: ComposerDraft,
  isCurrent: () => boolean,
) {
  if (questionAnswer || !content.length || sent || deliveryUncertain || isCurrent() || !thread?.id) return;
  const existing = composerPort.getComposerDraft(thread.id);
  if (existing?.text || existing?.attachments?.length) return;
  composerPort.setComposerDraft(thread.id, draft);
  if (state.active?.id === thread.id && !input.value) {
    composerPort.restoreComposerDraft();
    suggestionsPort.renderContextTray();
  }
}
