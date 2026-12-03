import type { DataView } from "../../shared/data-view.js";
import type { EngineItem } from "../../shared/engine/types.js";
import type { DeliveryPort, QueuePort } from "../contracts/features.js";
import type { FeatureOptions } from "./ports.js";

// Owns submission locks, pending message identity and optimistic reconciliation.
export function assembleDelivery({
  selection,
  viewUpdates,
  state,
  $,
  noticesPort,
}: FeatureOptions<"selection" | "viewUpdates" | "state" | "$", "notices", "delivery">): DeliveryPort {
  const promptSubmissions = new Map<string, symbol>();
  const pendingUserMessages = new Map<string, EngineItem>();
  const turnStarts = new Map<string, { clientId: string; confirm: (() => void) | null }>();
  let localUserSequence = 0;
  function releasePromptSubmission(token?: symbol) {
    if (token) for (const [key, value] of promptSubmissions) if (value === token) promptSubmissions.delete(key);
    viewUpdates.request("composerSubmit");
  }
  function pendingMessageOwner() {
    return state.active?.id || `new:${selection.current}`;
  }
  function renderPendingUserMessages() {
    for (const message of pendingUserMessages.values())
      if (message.owner === pendingMessageOwner() && message.turnId)
        viewUpdates.request("item", { item: message, turnId: message.turnId, root: $("#conversation"), live: false });
  }
  function setPendingMessageDelivery(id: string, delivery: string) {
    const message = pendingUserMessages.get(id);
    if (!message) return;
    message.delivery = delivery;
    if (message.owner === pendingMessageOwner() && message.turnId)
      viewUpdates.request("item", { item: message, turnId: message.turnId });
  }

  return {
    pendingMessages: () => Object.freeze([...pendingUserMessages.values()]),
    confirmMessage(message) {
      releasePromptSubmission(message.submissionToken);
      pendingUserMessages.delete(message.id);
      noticesPort.removePersistentError(message.id);
    },
    isSending: (owner) => promptSubmissions.has(owner),
    lock: (owner, token) => {
      promptSubmissions.set(owner, token);
      viewUpdates.request("composerSubmit");
    },
    lockIfFree: (owner, token) => {
      if (!promptSubmissions.has(owner)) promptSubmissions.set(owner, token);
    },
    nextMessageId: (prefix) => `${prefix}-${Date.now()}-${++localUserSequence}`,
    track: (message) => {
      pendingUserMessages.set(message.id, message);
    },
    hasMessage: (id) => pendingUserMessages.has(id),
    trackTurnStart(clientId, threadId, confirm) {
      turnStarts.set(threadId, { clientId, confirm });
    },
    settleTurnStart(clientId, threadId, accepted = true) {
      const pending = turnStarts.get(threadId);
      if (!pending || pending.clientId !== clientId) return;
      turnStarts.delete(threadId);
      if (accepted) pending.confirm?.();
    },
    discardTurnStart(threadId) {
      turnStarts.delete(threadId);
    },
    renderPendingUserMessages,

    pendingMessageOwner,
    releasePromptSubmission,

    setPendingMessageDelivery,
  };
}

export function createInputDeliveryEvents(
  queue: Pick<QueuePort, "refreshMessageQueue" | "settleQueuedMessage">,
  delivery: Pick<DeliveryPort, "settleTurnStart">,
) {
  return {
    queueChanged: (threadId?: string) => queue.refreshMessageQueue(threadId),
    userItem(item: DataView<EngineItem>, turnId?: string, threadId?: string) {
      if (turnId || item.clientId) queue.settleQueuedMessage(item, turnId, threadId);
      if (typeof threadId === "string" && typeof item.clientId === "string")
        delivery.settleTurnStart(item.clientId, threadId);
    },
  };
}
