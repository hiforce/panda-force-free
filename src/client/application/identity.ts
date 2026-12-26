import type { DataView } from "../../shared/data-view.js";
import type { EngineItem } from "../../shared/engine/types.js";
import type { DeliveryPort, IdentityPort } from "../contracts/features.js";
import type { StateReader } from "../contracts/ownership.js";
import type { FeatureOptions } from "./ports.js";
import { composerInputKey } from "../../shared/engine/composer-input.js";
import { agentMessageText } from "../conversation-presentation/markdown-core.js";
import { closestElement, findElement, findElements, requireElement } from "../core/dom.js";

type Item = DataView<EngineItem>;

function userMessageIdFamily(id: string) {
  return String(id).startsWith("local-") ? "local" : String(id).startsWith("host-user-") ? "rollout" : "app";
}

function hasCompetingSteering(pendingMessages: readonly Item[], message: Item, turnId: string, inputKey: string) {
  return pendingMessages.some(
    (pending) =>
      pending.id !== message.id &&
      pending.steer &&
      pending.owner === message.owner &&
      pending.turnId === turnId &&
      pending.delivery !== "failed" &&
      composerInputKey(pending.content) === inputKey,
  );
}

function matchesDeliveryReceipt(
  item: Item,
  message: Item,
  pendingMessages: readonly Item[],
  turnId: string,
  itemNotification: boolean,
) {
  if (item.clientId) return item.clientId === message.id;
  // Same-turn history can replay an older identical message under a different item ID.
  if (message.steer && message.delivery !== "sent") return false;
  const inputKey = composerInputKey(item.content);
  if (
    message.steer &&
    (!itemNotification ||
      userMessageIdFamily(item.id) !== "app" ||
      hasCompetingSteering(pendingMessages, message, turnId, inputKey))
  )
    return false;
  return !message.excludedItems?.includes(item.id) && composerInputKey(message.content) === inputKey;
}

function createSteeringEchoCorrelation(
  state: Pick<StateReader<"identity">, "items">,
  delivery: Pick<DeliveryPort, "pendingMessageOwner" | "pendingMessages" | "hasMessage" | "confirmMessage">,
  discardLocal: (id: string) => void,
) {
  const liveEchoes = new WeakSet<HTMLElement>();
  const echoByMessage = new WeakMap<Item, string | null>();

  function observe(item: Item, node: HTMLElement) {
    if (item.type !== "userMessage" || userMessageIdFamily(item.id) !== "app") return;
    liveEchoes.add(node);
    if (item.clientId) return;
    const owner = delivery.pendingMessageOwner();
    const matches = delivery
      .pendingMessages()
      .filter(
        (message) =>
          message.steer &&
          message.owner === owner &&
          message.turnId === node.dataset.userTurnId &&
          message.delivery !== "failed" &&
          !message.excludedItems?.includes(item.id) &&
          composerInputKey(message.content) === node.dataset.inputKey,
      );
    if (matches.length !== 1) return;
    const message = matches[0];
    const prior = echoByMessage.get(message);
    // Retain the native identity across a view rebuild. Two candidates are ambiguous.
    echoByMessage.set(message, prior === undefined || prior === item.id ? item.id : null);
  }

  function consume(item: Item, root: HTMLElement, turnId: string) {
    if (
      item.type !== "userMessage" ||
      !item.steer ||
      item.delivery !== "sent" ||
      item.owner !== delivery.pendingMessageOwner() ||
      !delivery.hasMessage(item.id)
    )
      return false;
    const inputKey = composerInputKey(item.content);
    if (hasCompetingSteering(delivery.pendingMessages(), item, turnId, inputKey)) return false;
    const existing = new Set((item.excludedItems ?? []).map((id) => state.items.get(id)));
    const echoes = new Set();
    for (const [id, node] of state.items) {
      if (
        userMessageIdFamily(id) === "app" &&
        (liveEchoes.has(node) || echoByMessage.get(item) === id) &&
        root.contains(node) &&
        !existing.has(node) &&
        !node.dataset.clientId &&
        node.dataset.userTurnId === turnId &&
        node.dataset.inputKey === inputKey
      )
        echoes.add(node);
    }
    if (echoes.size !== 1) return false;
    delivery.confirmMessage(item);
    discardLocal(item.id);
    return true;
  }
  return { observe, consume, observed: (message: Item, id: string) => echoByMessage.get(message) === id };
}

// Reconciles message aliases from native and rollout sources within a turn.
export function assembleIdentity({
  mutations,
  deliveryPort,
  state,
}: FeatureOptions<"mutations" | "state", "delivery", "identity">): IdentityPort {
  const steering = createSteeringEchoCorrelation(state, deliveryPort, (id) => mutations.collection("items").delete(id));
  function claimEquivalentUserMessage(item: Item, root: HTMLElement, turnId: string) {
    const family = userMessageIdFamily(item.id);
    if (family === "local") return null;
    for (const [id, node] of state.items) {
      if (userMessageIdFamily(id) === "local" || !root.contains(node) || node.dataset.userTurnId !== turnId) continue;
      if (item.clientId && node.dataset.clientId === item.clientId) {
        // Legacy replay assigns a different item ID to the same acknowledged input.
        mutations.collection("items").set(item.id, node);
        return node;
      }
      if (
        item.clientId ||
        userMessageIdFamily(id) === family ||
        node.dataset.inputKey !== composerInputKey(item.content)
      )
        continue;
      // Only use content to reconcile different sources, once per source.
      if ([...state.items].some(([alias, element]) => element === node && userMessageIdFamily(alias) === family))
        continue;
      mutations.collection("items").set(item.id, node);
      return node;
    }
    return null;
  }
  function agentMessageIdFamily(id: string) {
    const value = String(id || "");
    return /^item[-_]/.test(value) ? "app" : /^(?:msg_|host-message-)/.test(value) ? "rollout" : "";
  }
  function messagePhase(item: Item, element?: HTMLElement) {
    if (item.phase) return item.phase;
    const known = element?.dataset.messagePhase;
    if (known && known !== "pending") return known;
    // A delta without phase metadata is not evidence of a final answer.
    return item.status === "inProgress" ? "pending" : "final_answer";
  }
  function claimEquivalentAgentMessage(item: Item, turnId: string) {
    const family = agentMessageIdFamily(item.id);
    if (!family) return null;
    const text = agentMessageText(item, ""),
      commentary = messagePhase(item) !== "final_answer";
    for (const [id, node] of state.items) {
      if (agentMessageIdFamily(id) === family || closestElement("[data-turn-id]", node)?.dataset.turnId !== turnId)
        continue;
      const body = findElement(".message-text", node),
        existingCommentary = node.dataset.localConversationCommentary !== undefined;
      if (existingCommentary === commentary && body?.dataset.raw === text) {
        mutations.collection("items").set(item.id, node);
        return node;
      }
    }
    return null;
  }
  function placeAgentMessage(el: HTMLElement, item: Item, timeline: HTMLElement) {
    const phase = messagePhase(item, el),
      commentary = phase !== "final_answer",
      slot = requireElement(commentary ? ".turn-event-stream" : ".turn-final-slot", timeline);
    el.dataset.messagePhase = phase;
    el.className = commentary ? "assistant-response assistant-commentary" : "assistant-response";
    if (commentary) {
      delete el.dataset.localConversationFinalAssistant;
      el.dataset.localConversationCommentary = "";
    } else {
      delete el.dataset.localConversationCommentary;
      el.dataset.localConversationFinalAssistant = "";
    }
    if (el.parentElement !== slot) slot.append(el);
  }
  function imageCwd(item: object = {}) {
    const cwd = "cwd" in item && typeof item.cwd === "string" ? item.cwd : "";
    return cwd || state.active?.cwd || state.config.defaultCwd || ".";
  }
  function claimOptimisticUser(item: Item, root: HTMLElement, turnId: string, itemNotification = false) {
    if (String(item.id).startsWith("local-")) return null;
    const pendingMessages = deliveryPort.pendingMessages();
    const message = pendingMessages.find(
      (message) =>
        message.owner === deliveryPort.pendingMessageOwner() &&
        message.delivery !== "failed" &&
        matchesDeliveryReceipt(
          item,
          message,
          pendingMessages,
          turnId,
          itemNotification || steering.observed(message, item.id),
        ) &&
        !message.excludedTurns?.includes(turnId) &&
        (message.turnId === "optimistic" || message.turnId === turnId),
    );
    let el = message && state.items.get(message.id);
    if (message) {
      deliveryPort.confirmMessage(message);
      // A rebuilt history may discard the optimistic node; the native item recreates it.
    }
    if (!el) {
      const candidates = [...findElements('.user-turn[data-optimistic-user="true"]', root)];
      el = candidates.find((node) => {
        const pending = deliveryPort.pendingMessages().find((message) => state.items.get(message.id) === node);
        return (
          !pending &&
          (node.dataset.steer !== "true" || node.dataset.userTurnId === turnId) &&
          node.dataset.inputKey === composerInputKey(item.content)
        );
      });
    }
    if (!el) return null;
    for (const [id, node] of state.items) if (node === el) mutations.collection("items").delete(id);
    delete el.dataset.optimisticUser;
    mutations.collection("items").set(item.id, el);
    return el;
  }
  return {
    claimOptimisticUser,
    consumeAcknowledgedSteering: steering.consume,
    observeLiveUserEcho: steering.observe,
    imageCwd,

    claimEquivalentUserMessage,
    claimEquivalentAgentMessage,
    placeAgentMessage,
  };
}
