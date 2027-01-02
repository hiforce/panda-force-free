import { validHarnessAttachments, storedHarnessAttachment } from "../../shared/harness/attachments.js";
import { validateTurnAttachments } from "./turn-capabilities.js";
import { randomUUID } from "node:crypto";
import { needsAttachmentWorkspace, stripAttachmentWorkspaceContext } from "../../shared/attachment-workspace.js";
import { HarnessError, HarnessPromptError } from "../../shared/harness/contracts.js";
import { validId, type Execution, type HarnessConversationOptions } from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import type { HarnessPrincipal } from "./registry.js";
import { deliverHarnessSteering, type HarnessSteeringInput } from "./turn-steering.js";

interface TurnControls extends Pick<HarnessConversationOptions, "metadata"> {
  records: Pick<HarnessConversationStore, "owned" | "fenced" | "write" | "now">;
  executionFor(conversationId: string): Execution | undefined;
}

interface SteeringPorts extends TurnControls, Pick<HarnessConversationOptions, "attachments" | "instructions"> {
  stopped(): boolean;
}

export function canSteerHarnessTurn(execution: Execution, stopped: () => boolean) {
  return (
    !stopped() &&
    !execution.cancelled &&
    !execution.finishing &&
    Boolean(execution.native && execution.agent?.steering?.ready())
  );
}
export async function steerHarnessTurn(
  ports: SteeringPorts,
  principal: HarnessPrincipal,
  id: string,
  input: HarnessSteeringInput,
) {
  const attachmentIds = input.attachmentIds ?? [];
  if (
    !validId(input.requestId) ||
    !validId(input.expectedTurnId) ||
    Buffer.byteLength(input.text) > 256 * 1024 ||
    (!input.text.trim() && !attachmentIds.length) ||
    (input.clientId !== undefined && !/^[a-zA-Z0-9:._-]{1,128}$/.test(input.clientId)) ||
    !validHarnessAttachments(attachmentIds)
  )
    throw new HarnessError("invalidInput");
  const selected = await ports.records.owned(principal, id);
  const attachments = await ports.attachments(principal, attachmentIds, selected);
  const execution = ports.executionFor(id);
  if (execution?.steering) throw new HarnessError("busy", 409);
  const work = deliverHarnessSteering({
    metadata: ports.metadata,
    owner: principal.owner,
    conversationId: id,
    input,
    validateTurn: async (tx) => {
      const conversation = await ports.records.owned(principal, id, tx);
      if (conversation.activeRunId !== input.expectedTurnId || execution?.run.id !== input.expectedTurnId)
        throw new HarnessError("busy", 409);
      if (!execution.agent?.steering) throw new HarnessError("capabilityUnavailable", 409);
      if (!canSteerHarnessTurn(execution, ports.stopped)) throw new HarnessError("busy", 409);
      validateTurnAttachments(execution.turnCapabilities, attachments);
      await ports.records.fenced(tx, execution.run);
    },
    send: async () => {
      const native = execution?.native;
      const steering = execution?.agent?.steering;
      if (!execution || !native || !steering || !canSteerHarnessTurn(execution, ports.stopped))
        throw new HarnessPromptError("busy", false, 409);
      const text = stripAttachmentWorkspaceContext(input.text);
      const context = needsAttachmentWorkspace({ text, hasAttachments: attachments.length > 0 })
        ? await ports.instructions?.(selected)
        : undefined;
      if (
        ports.executionFor(id) !== execution ||
        execution.native !== native ||
        !canSteerHarnessTurn(execution, ports.stopped)
      )
        throw new HarnessPromptError("busy", false, 409);
      await steering.send(native, { text: context ? context + "\n\n" + text : text, attachments });
    },
    append: async (tx) => {
      const { current, conversation } = await ports.records.fenced(tx, execution!.run);
      const seq = ++conversation.lastSeq;
      await ports.records.write(tx, conversation, [
        {
          type: "message",
          seq,
          message: {
            id: randomUUID(),
            seq,
            runId: current.id,
            role: "user",
            clientId: input.clientId,
            steered: true,
            runtimeId: current.runtimeId,
            model: current.model,
            text: input.text,
            attachments: attachments.map(storedHarnessAttachment),
            status: "complete",
            createdAt: ports.records.now(),
          },
        },
      ]);
    },
  });
  if (execution) execution.steering = work;
  try {
    return await work;
  } finally {
    if (execution) execution.steering = undefined;
  }
}
export async function cancelHarnessTurn(
  ports: TurnControls,
  principal: HarnessPrincipal,
  id: string,
  expectedTurnId?: string,
) {
  const conversation = await ports.records.owned(principal, id),
    execution = ports.executionFor(id);
  if (!conversation.activeRunId) return;
  if (expectedTurnId && conversation.activeRunId !== expectedTurnId) throw new HarnessError("busy", 409);
  if (!execution || execution.run.id !== conversation.activeRunId) throw new HarnessError("deliveryUncertain", 409);
  execution.cancelled = true;
  if (execution.agent && execution.native) await execution.agent.cancel(execution.native);
}
export async function respondHarnessPermission(
  ports: TurnControls,
  principal: HarnessPrincipal,
  id: string,
  publicId: string,
  optionId: string | null,
) {
  const conversation = await ports.records.owned(principal, id),
    execution = ports.executionFor(id),
    permission = conversation.permissions.find((value) => value.id === publicId),
    nativeId = execution?.permissions.get(publicId);
  if (!permission || !nativeId || !execution?.agent || execution.run.id !== conversation.activeRunId)
    throw new HarnessError("notFound", 404);
  if (optionId && !permission.options.some((option) => option.id === optionId)) throw new HarnessError("invalidInput");
  await execution.agent.respondPermission(nativeId, optionId);
  execution.permissions.delete(publicId);
  await ports.metadata.transaction(async (tx) => {
    const { conversation } = await ports.records.fenced(tx, execution.run);
    conversation.permissions = conversation.permissions.filter((value) => value.id !== publicId);
    await ports.records.write(tx, conversation);
  });
}
