import { CreationError, type CreationContextReceipt } from "../contracts.js";
import { creationRecord, creationText } from "../validation.js";
import type { ApplicationToolDefinition, ApplicationToolResult } from "../../../shared/engine/application-tools.js";
import { stableJson } from "../../../shared/stable-json.js";

const name = "panda_creation_turn";
const textLimit = 6000;
const deliveryFailureLimit = 4;
const deliveryStopped = "Repeated invalid delivery selections. End this run; the user may retry.";
const chooseAfterClarification =
  'Use the answer to resolve the original request. If the user requested a deliverable, call panda_creation_turn with {"action":"deliver"}, read current context, then create or save the requested artifact. For a conversational answer, call panda_creation_turn with action reply.';
export const creationDialogueInstructions =
  "Choose what to do with the latest user message before rendering or saving. " +
  "For a question, a request for explanation, or feedback that does not clearly ask for a change, " +
  "answer directly with panda_creation_turn action reply. If the answer depends on a saved result, " +
  "read the relevant authorized context or original first. Preserve any previously saved result. " +
  "Keep tool names, parameter names, internal numbers, status codes and raw errors out of questions, progress updates and replies. Describe what happened in the user’s language. Resolve tool arguments yourself. Only ask about decisions that change the requested result, cost or provider. Never ask again for a decision already made. " +
  "If an essential detail or the requested change is ambiguous, use action clarify with one focused question. " +
  chooseAfterClarification +
  " When the user clearly requests an artifact or revision and no clarification is needed, use action deliver and read current context before rendering or saving. " +
  "For action deliver omit text; it is not a conversational reply. " +
  "Output-type, rendering and saving instructions below apply only to action deliver. " +
  "After action reply, stop. The application displays the reply text as the final answer.";

const tool: ApplicationToolDefinition = {
  name,
  description: "Reply to the user, ask for an essential missing detail, or begin an explicitly requested deliverable.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["action"],
    properties: {
      action: { type: "string", enum: ["reply", "clarify", "deliver"] },
      text: {
        type: "string",
        maxLength: textLimit,
        description: "Required for reply or clarify; optional and ignored for deliver.",
      },
    },
  },
};

function dialogueSelection(input: unknown): { action: "deliver" } | { action: "reply" | "clarify"; text: string } {
  const { action, text } = creationRecord(input, ["action", "text"]);
  if (action === "deliver" && (text === undefined || (typeof text === "string" && text.length <= textLimit)))
    return { action } as const;
  if (action === "reply" || action === "clarify")
    return { action, text: creationText(text, action === "reply" ? textLimit : 1000) };
  throw new CreationError("invalidInput");
}

export function creationDialogue(enabled: boolean, stopInvalidDelivery: () => void) {
  let delivery = !enabled;
  let reply: { text: string; context: CreationContextReceipt } | undefined;
  let asking = false;
  let failures = 0;
  const delivering = () => delivery && !asking;
  const retryDelivery = () => {
    if (delivery || reply || asking) return !reply;
    if (++failures < deliveryFailureLimit) return true;
    if (failures === deliveryFailureLimit) stopInvalidDelivery();
    return false;
  };
  const invalidSelection = (): ApplicationToolResult => {
    const retryable = retryDelivery();
    return {
      success: false,
      text: stableJson({
        error: "invalidInput",
        retryable,
        action: retryable
          ? 'Use {"action":"deliver"} for a deliverable, {"action":"reply","text":"..."} for an answer, or {"action":"clarify","text":"..."} for a question.'
          : deliveryStopped,
      }),
    };
  };
  return {
    definitions: enabled ? [tool] : [],
    handles: (method: string) => enabled && method === name,
    delivering,
    answer: () => reply,
    blockedDelivery(): ApplicationToolResult | undefined {
      if (delivering()) return;
      const retryable = retryDelivery();
      return {
        success: false,
        text: stableJson({
          error: "deliveryRequired",
          retryable,
          action: reply
            ? "A conversational reply was already recorded. End this turn."
            : asking
              ? "Wait for the pending answer, then follow the clarification result."
              : retryable
                ? chooseAfterClarification
                : deliveryStopped,
        }),
      };
    },
    async call(
      input: unknown,
      ask: (question: string) => Promise<unknown>,
      readContext: () => CreationContextReceipt,
    ): Promise<ApplicationToolResult> {
      if (reply || asking)
        return {
          success: false,
          text: stableJson({
            error: "conflict",
            retryable: false,
            action: reply
              ? "A conversational reply was already recorded. End this turn."
              : "Wait for the pending answer.",
          }),
        };
      let selection: ReturnType<typeof dialogueSelection>;
      try {
        selection = dialogueSelection(input);
      } catch (error) {
        if (error instanceof CreationError && error.code === "invalidInput") return invalidSelection();
        throw error;
      }
      failures = 0;
      if (selection.action === "deliver") {
        delivery = true;
        return { success: true, text: "Deliverable authorized for this turn. Read current context before writing." };
      }
      if (selection.action === "reply") {
        reply = { text: selection.text, context: readContext() };
        delivery = false;
        return { success: true, text: "Reply recorded. End this turn." };
      }
      const question = selection.text;
      delivery = false;
      asking = true;
      try {
        return { success: true, text: stableJson({ answers: await ask(question), next: chooseAfterClarification }) };
      } finally {
        asking = false;
      }
    },
  };
}
