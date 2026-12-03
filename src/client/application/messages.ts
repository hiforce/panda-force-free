import type { DataView } from "../../shared/data-view.js";
import type { EngineItem } from "../../shared/engine/types.js";
import type { MessagesPort } from "../contracts/features.js";
import type { ConversationRendererServices } from "../conversation-renderers/types.js";
import type { FeatureOptions } from "./ports.js";
import { findElement } from "../core/dom.js";
import {
  isConversationInteraction,
  isRetainedConversationItem,
} from "../conversation-interactions/history-projection.js";
import { closeEarlierAsyncQuestions } from "../conversation-interactions/async-questions.js";
import { isAsyncQuestionReply, readAsyncQuestions } from "../../shared/engine/async-questions.js";
import { createBuiltinConversationRenderers } from "../conversation-renderers/index.js";
// Reconciles identity and dispatches through the session-local renderer registry.
type MessageOptions = FeatureOptions<
  "viewUpdates" | "mutations" | "$" | "state" | "t",
  "turnFrames" | "identity" | "sideTasks" | "viewport" | "activity" | "queue" | "timing" | "clipboard" | "review",
  "messages"
> & { sendQuestionAnswer: ConversationRendererServices["sendQuestionAnswer"] };

export function assembleMessages(options: MessageOptions): MessagesPort {
  const {
    turnFramesPort,
    viewUpdates,
    mutations,
    $,
    state,
    t,
    identityPort,
    sideTasksPort,
    viewportPort,
    activityPort,
    sendQuestionAnswer,
    queuePort,
    timingPort,
    clipboardPort,
    reviewPort,
  } = options;
  const renderers = createBuiltinConversationRenderers({
    state,
    mutations,
    turnFramesPort,
    activityPort,
    sendQuestionAnswer,
    timingPort,
    viewUpdates,
    t,
    queuePort,
    identityPort,
    clipboardPort,
    reviewPort,
    sideTasksPort,
  });
  function upsertItem(
    item: DataView<EngineItem>,
    turnId: string,
    root: HTMLElement | null = $("#conversation"),
    live = true,
    itemNotification = false,
  ) {
    if (!root) return;
    if (!live) return renderItem(item, turnId, root, live, itemNotification);
    viewportPort.preserveReadingPosition(() => renderItem(item, turnId, root, live, itemNotification));
  }
  function renderItem(
    item: DataView<EngineItem>,
    turnId: string,
    root: HTMLElement,
    live: boolean,
    itemNotification: boolean,
  ) {
    findElement("#emptyState", root)?.remove();
    let el = state.items.get(item.id) || null;
    const questions = readAsyncQuestions(item);
    if (el && !root.contains(el) && !isRetainedConversationItem(el)) {
      renderers.release(el);
      mutations.collection("items").delete(item.id);
      el = null;
    }
    if (identityPort.consumeAcknowledgedSteering(item, root, turnId)) {
      if (el) {
        renderers.release(el);
        el.remove();
      }
      return;
    }
    const followSubmission = live && !el && item.type === "userMessage" && String(item.id).startsWith("local-");
    if (!el && item.type === "userMessage")
      el =
        identityPort.claimOptimisticUser(item, root, turnId, itemNotification) ||
        identityPort.claimEquivalentUserMessage(item, root, turnId);
    // History hydration and aliases of an existing prompt are not new answers.
    if (!el && live && isAsyncQuestionReply(item)) {
      closeEarlierAsyncQuestions(root, t);
      viewUpdates.request("sessionWorkspace");
    }
    if (
      !el &&
      questions &&
      "questionSourceId" in item &&
      typeof item.questionSourceId === "string" &&
      item.questionSourceId
    ) {
      const alias = state.items.get(item.questionSourceId);
      if (alias?.matches("[data-async-question-card]")) {
        el = alias;
        el.dataset.itemId = String(item.id);
        mutations.collection("items").set(item.id, el);
      }
    }
    if (!el && item.type === "agentMessage" && !questions) el = identityPort.claimEquivalentAgentMessage(item, turnId);
    const renderer = renderers.resolve(item);
    if (!renderer) return;
    const newLiveItem = itemNotification && !el;
    el = renderers.render(renderer, { item, turnId, root, element: el });
    if (!el) return;
    if (newLiveItem) identityPort.observeLiveUserEcho(item, el);
    if (renderer.itemRoot !== false) {
      el.dataset.itemId = String(item.id);
      mutations.collection("items").set(item.id, el);
    }
    if (live) viewportPort.scrollBottom({ force: followSubmission });
  }
  function appendAssistantDelta(params: Parameters<MessagesPort["appendAssistantDelta"]>[0]) {
    const existing = state.items.get(params.itemId);
    // Structured controls own their payload; a late text delta cannot replace them.
    if (existing && isConversationInteraction(existing)) return;
    const body = existing && findElement(".message-text", existing);
    upsertItem(
      {
        id: params.itemId,
        type: "agentMessage",
        status: "inProgress",
        text: (body?.dataset.raw || "") + (params.delta || ""),
        receivedAt: existing?.dataset.messageTimestamp || params.pandaReceivedAt,
      },
      params.turnId,
    );
  }
  return { upsertItem, appendAssistantDelta, releaseItem: (node) => renderers.release(node) };
}
