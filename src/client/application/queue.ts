import type { DataView } from "../../shared/data-view.js";
import type { ComposerAttachment, NativeInput } from "../../shared/data-contracts.js";
import type { EngineItem } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { InputSessionsPort, QueuePort, SuggestionsPort } from "../contracts/features.js";
import type { ClientRpc, QueuedSubmission } from "../contracts/rpc.js";
import type { FeatureOptions } from "./ports.js";
import { restoreComposerInput } from "./input-recovery.js";
import { localizeText, setOpaqueText } from "../i18n/index.js";
import { errorMessage } from "../../shared/errors.js";

import {
  attachmentsFromInput,
  buildComposerInput,
  composerInputKey,
  composerTextFromInput,
} from "../../shared/engine/composer-input.js";
import { deliveryIsUncertain, queueFailureNotice } from "./input-errors.js";
import { prepareSessionSkillInput } from "../composer/session-skills-api.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";

// Owns queued input, reconciliation versions, cancellation and uncertain acknowledgements.
type QueueStatus = "sending" | "queued" | "starting" | "failed" | "unconfirmed" | "cancelling";
type QueueMessage = {
  clientId: string;
  owner: string;
  queueId?: string;
  text: string;
  content: readonly NativeInput[];
  attachments: readonly DataView<ComposerAttachment>[];
  status: QueueStatus;
  submissionToken?: symbol;
  excludedTurns: Set<string>;
};

type QueueOptions = FeatureOptions<
  "selection" | "viewUpdates" | "mutations" | "$" | "t" | "state",
  "transport" | "delivery" | "notices" | "uploads" | "composer" | "models",
  "queue"
> & {
  suggestionsPort: Pick<SuggestionsPort, "closeComposerAutocomplete" | "renderContextTray">;
  prepareInputSession: InputSessionsPort["prepareInputSession"];
};

export function assembleQueue(options: QueueOptions): QueuePort {
  const { transportPort, $, t, state, deliveryPort, noticesPort } = options;
  const queuedMessages = new Map<string, QueueMessage>();
  const settledQueueMessages = new Set<string>();
  const queueReadVersions = new Map<string, number>();
  function renderMessageQueue() {
    const root = $("#messageQueue");
    if (!root) return;
    const messages = [...queuedMessages.values()].filter(
      (message) => message.owner === deliveryPort.pendingMessageOwner(),
    );
    renderQueueRows(root, messages, t, cancelQueuedMessage);
  }
  function settleQueuedMessage(item: DataView<EngineItem>, turnId?: string, threadId = state.active?.id) {
    if (String(item.id).startsWith("local-")) return;
    if (item.clientId) settledQueueMessages.add(item.clientId);
    const message = item.clientId
      ? queuedMessages.get(item.clientId)
      : [...queuedMessages.values()].find(
          (message) =>
            message.owner === threadId &&
            message.status === "starting" &&
            (!turnId || !message.excludedTurns.has(turnId)) &&
            composerInputKey(message.content || [{ type: "text", text: message.text }]) ===
              composerInputKey(item.content),
        );
    if (message?.owner !== threadId) return;
    if (!message) return;
    removeSettled(message);
    deliveryPort.releasePromptSubmission(message.submissionToken);
    renderMessageQueue();
  }
  function removeSettled(message: QueueMessage) {
    settledQueueMessages.add(message.clientId);
    if (message.queueId) settledQueueMessages.add(legacyQueueClientId(message.owner, message.queueId));
    queuedMessages.delete(message.clientId);
  }
  function acknowledgeQueueAdd(message: QueueMessage, queueId: string) {
    const legacyId = legacyQueueClientId(message.owner, queueId);
    const alias = queuedMessages.get(legacyId);
    if (alias) queuedMessages.delete(legacyId);
    message.queueId = queueId;
    if (settledQueueMessages.has(message.clientId) || settledQueueMessages.has(legacyId)) {
      removeSettled(message);
      return;
    }
    message.status = alias?.status === "cancelling" ? "cancelling" : "queued";
  }
  async function refreshMessageQueue(threadId = state.active?.id) {
    if (!threadId) return;
    const version = (queueReadVersions.get(threadId) || 0) + 1;
    queueReadVersions.set(threadId, version);
    try {
      const data = await readQueuePages(transportPort.rpc, threadId, () => queueReadVersions.get(threadId) === version);
      if (!data || queueReadVersions.get(threadId) !== version) return;
      const present = new Set<string>();
      const byQueueId = new Map<string, QueueMessage>();
      for (const message of queuedMessages.values())
        if (message.owner === threadId && message.queueId) byQueueId.set(message.queueId, message);
      for (const entry of data) {
        const legacyId = legacyQueueClientId(threadId, entry.id);
        const known = entry.clientUserMessageId ? queuedMessages.get(entry.clientUserMessageId) : undefined;
        const existing = known?.owner === threadId ? known : byQueueId.get(entry.id);
        const clientId = existing?.clientId ?? entry.clientUserMessageId ?? legacyId;
        if (settledQueueMessages.has(clientId) || settledQueueMessages.has(legacyId)) continue;
        present.add(clientId);
        if (existing) {
          existing.queueId = entry.id;
          if (existing.status !== "cancelling") existing.status = "queued";
          deliveryPort.releasePromptSubmission(existing.submissionToken);
        } else {
          const thread = state.threads.find((thread) => thread.id === threadId);
          queuedMessages.set(clientId, {
            clientId,
            owner: threadId,
            queueId: entry.id,
            text: composerTextFromInput(entry.input),
            content: entry.input,
            attachments: attachmentsFromInput(entry.input),
            status: "queued",
            excludedTurns: new Set((thread?.turns || []).map((turn) => turn.id)),
          });
        }
      }
      for (const message of queuedMessages.values())
        if (message.owner === threadId && message.status === "queued" && !present.has(message.clientId))
          message.status = "starting";
      renderMessageQueue();
    } catch {
      /* Keep acknowledged and pending messages visible while offline. */
    }
  }
  async function cancelQueuedMessage(message: QueueMessage) {
    if (message.status === "failed") {
      queuedMessages.delete(message.clientId);
      renderMessageQueue();
      return;
    }
    if (message.status !== "queued" || !message.queueId) return;
    const { owner, queueId } = message;
    const findCurrent = () =>
      [...queuedMessages.values()].find((candidate) => candidate.owner === owner && candidate.queueId === queueId);
    message.status = "cancelling";
    renderMessageQueue();
    try {
      await transportPort.rpc("thread/queue/delete", { threadId: owner, queuedSubmissionId: queueId });
      removeSettled(findCurrent() ?? message);
    } catch (error) {
      const current = findCurrent();
      if (current) current.status = "queued";
      noticesPort.addPersistentError(errorMessage(error));
    }
    renderMessageQueue();
    refreshMessageQueue(message.owner);
  }
  const queuePrompt = createQueueSubmission(options, {
    queuedMessages,
    renderMessageQueue,
    refreshMessageQueue,
    acknowledgeQueueAdd,
  });
  function bind() {
    $("#queueButton").onclick = () => void queuePrompt();
  }
  return {
    bind,
    renderMessageQueue,
    refreshMessageQueue,
    queuePrompt,
    settleQueuedMessage,
  };
}

function legacyQueueClientId(threadId: string, queueId: string) {
  return `legacy-queue:${JSON.stringify([threadId, queueId])}`;
}

async function readQueuePages(rpc: ClientRpc, threadId: string, isCurrent: () => boolean) {
  const rows: QueuedSubmission[] = [];
  const seen = new Set<string>();
  let cursor: string | null | undefined;
  // An incomplete snapshot cannot reconcile the previous visible queue.
  for (let page = 0; page < 100; page++) {
    const result = await rpc("thread/queue/list", { threadId, limit: 100, ...(cursor ? { cursor } : {}) });
    if (!isCurrent()) return null;
    rows.push(...(result.data ?? []));
    cursor = result.nextCursor;
    if (!cursor) return rows;
    if (seen.has(cursor)) return null;
    seen.add(cursor);
  }
  return null;
}

function renderQueueRows(
  root: HTMLElement,
  messages: readonly QueueMessage[],
  t: Translate,
  cancelQueuedMessage: (message: QueueMessage) => void,
) {
  root.hidden = !messages.length;
  root.replaceChildren();
  for (const message of messages) {
    const row = document.createElement("div");
    row.className = "message-queue-row";
    row.dataset.status = message.status;
    row.dataset.clientId = message.clientId;
    const body = document.createElement("span");
    body.className = "message-queue-text";
    body.dataset.i18nIgnore = "";
    setOpaqueText(
      body,
      [message.text, message.attachments?.map((attachment) => attachment.name).join(", ")]
        .filter(Boolean)
        .join(" · ") || t("common.image"),
    );
    const status = document.createElement("span");
    status.className = "message-queue-status";
    localizeText(
      status,
      {
        sending: "common.queueing",
        queued: "common.queued",
        starting: "common.startingMessage",
        failed: "composer.queueFailed",
        unconfirmed: "common.queueUnconfirmed",
        cancelling: "common.cancelling",
      }[message.status],
      undefined,
      t,
    );
    row.append(body, status);
    if ((message.status === "queued" && message.queueId) || message.status === "failed") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "message-queue-cancel";
      localizeText(
        button,
        message.status === "failed" ? "common.dismissingMessage" : "common.cancelQueuedMessage",
        undefined,
        t,
      );
      button.onclick = () => cancelQueuedMessage(message);
      row.append(button);
    }
    root.append(row);
  }
}

function createQueueSubmission(
  options: QueueOptions,
  {
    queuedMessages,
    renderMessageQueue,
    refreshMessageQueue,
    acknowledgeQueueAdd,
  }: {
    queuedMessages: Map<string, QueueMessage>;
    renderMessageQueue(): void;
    refreshMessageQueue(threadId: string): Promise<void>;
    acknowledgeQueueAdd(message: QueueMessage, queueId: string): void;
  },
) {
  const {
    transportPort,
    selection,
    viewUpdates,
    mutations,
    $,
    t,
    state,
    deliveryPort,
    noticesPort,
    uploadsPort,
    composerPort,
    modelsPort,
    suggestionsPort,
    prepareInputSession,
  } = options;
  return async function queuePrompt() {
    if (!composerPort.canQueuePrompt()) return;
    if (creationSessionRoute()) {
      $("#composer").requestSubmit();
      return;
    }
    const input = $("#prompt"),
      text = input.value.trim(),
      attachments = [...state.composerAttachments],
      skillSelections = composerPort.readComposerSkills(),
      content = buildComposerInput(text, attachments),
      owner = deliveryPort.pendingMessageOwner();
    if (
      (!text && !attachments.length) ||
      !uploadsPort.composerAttachmentsReady() ||
      composerPort.promptComposing ||
      deliveryPort.isSending(owner)
    )
      return;
    const generation = selection.current,
      token = Symbol(),
      clientId = deliveryPort.nextMessageId("queue");
    let thread: QueueOptions["state"]["active"] = state.active,
      dispatchStarted = false;
    const current = () => generation === selection.current && state.active?.id === thread?.id;
    const message: QueueMessage = {
      clientId,
      owner,
      text,
      content,
      attachments,
      status: "sending",
      submissionToken: token,
      excludedTurns: new Set(
        [...(thread?.turns || []).map((turn) => turn.id), ...state.turns.keys(), composerPort.activeTurnId()].filter(
          Boolean,
        ),
      ),
    };
    const mentions = state.composerMentions,
      model = state.selectedModel,
      productProjectId = state.newSessionProjectId,
      cwd = thread?.cwd || ($("#projectPath").textContent ?? "").replace(/^~/, state.config.home),
      policy = modelsPort.permissionThreadPolicy();
    queuedMessages.set(clientId, message);
    deliveryPort.lock(owner, token);
    suggestionsPort.closeComposerAutocomplete();
    renderMessageQueue();
    composerPort.composerHistory.record({ text, mentions, attachments });
    input.value = "";
    mutations.set("composerMentions", []);
    mutations.set("composerAttachments", []);
    uploadsPort.renderComposerAttachments();
    suggestionsPort.renderContextTray();
    viewUpdates.request("composerLayout");
    try {
      const preparedContent = await prepareSessionSkillInput(content, skillSelections, owner, t);
      message.content = preparedContent;
      thread = await prepareInputSession({
        thread,
        cwd,
        model,
        policy: policy,
        projectId: productProjectId,
        generation,
        pending: message,
        token: token,
        onCreated: (created) => {
          thread = created;
        },
      });
      if (!current()) throw new Error(t("composer.queueFailed"));
      dispatchStarted = true;
      const result = await transportPort.rpc("thread/queue/add", {
        threadId: thread.id,
        clientUserMessageId: clientId,
        input: preparedContent,
      });
      acknowledgeQueueAdd(message, result.queuedSubmission.id);
      refreshMessageQueue(thread.id);
    } catch (error) {
      if (!queuedMessages.has(clientId)) return;
      const uncertain = deliveryIsUncertain(error, dispatchStarted);
      // A queue snapshot can confirm an add even if its acknowledgement was lost.
      if (!message.queueId) message.status = uncertain ? "unconfirmed" : "failed";
      if (current() && !uncertain && !message.queueId && !input.value && !state.composerAttachments.length) {
        const original = { text, mentions, attachments };
        restoreComposerInput(original, { input, mutations, uploadsPort, suggestionsPort, viewUpdates });
      }
      if (current() && !message.queueId && !uncertain) noticesPort.addPersistentError(queueFailureNotice(error, t));
      if (dispatchStarted && thread) refreshMessageQueue(thread.id);
    } finally {
      deliveryPort.releasePromptSubmission(token);
      if (
        message.status === "failed" &&
        !current() &&
        thread?.id &&
        !composerPort.getComposerDraft(thread.id)?.text &&
        !composerPort.getComposerDraft(thread.id)?.attachments?.length
      ) {
        composerPort.setComposerDraft(thread.id, { text, mentions, attachments, skills: skillSelections });
        if (state.active?.id === thread.id && !input.value && !state.composerAttachments.length) {
          composerPort.restoreComposerDraft();
          suggestionsPort.renderContextTray();
        }
      }
      renderMessageQueue();
      viewUpdates.request("composerSubmit");
    }
  };
}
