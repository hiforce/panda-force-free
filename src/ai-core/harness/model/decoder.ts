import { modelFrames } from "./framing.js";
import { record, usageReceipt } from "./receipt.js";
import type { ModelProtocol } from "./request.js";
import type { ProviderUsageReceipt } from "../../usage/contracts.js";
import { responseText } from "./responses.js";
export class ProviderFailure extends Error {}
type Event = Record<string, unknown>;

function chatDecoder(
  streaming: boolean,
  identify: (value: unknown) => void,
  usage: (value: unknown) => void,
  emit: (text: string) => void,
  stop: (complete: boolean) => void,
) {
  let stopped = false;
  function chatChoice(choice: Event) {
    if (stopped || choice.index !== 0) throw Error("invalidChoice");
    emitMessage(choice);
    if (choice.finish_reason != null) {
      stopped = true;
      stop(choice.finish_reason === "stop");
    }
  }
  function emitMessage(choice: Event) {
    const message = record((streaming ? choice.delta : choice.message) ?? {});
    if ((!streaming || message.role !== undefined) && message.role !== "assistant") throw Error("unexpectedModelRole");
    const text = message.content;
    if (typeof text === "string" && text) emit(text);
  }
  function chat(event: Event) {
    identify(event.id);
    if (!Array.isArray(event.choices) || event.choices.length > 1) throw Error("invalidChoices");
    for (const item of event.choices) chatChoice(record(item));
    if (event.usage != null) {
      if (!stopped) throw Error("prematureUsage");
      usage(event.usage);
    }
  }
  return chat;
}
// Only public text deltas are emitted. Never treat reasoning, tool payloads or a partial
// usage observation as a reply or billable receipt.
export function modelDecoder(protocol: ModelProtocol, streaming: boolean, onText: (delta: string) => void) {
  let id = "",
    terminal = false,
    closed = false,
    stopped = false,
    hasText = false,
    complete = false,
    receipt: ProviderUsageReceipt | undefined;
  function emit(text: string) {
    if (text.trim()) hasText = true;
    onText(text);
  }
  function identify(value: unknown) {
    if (typeof value !== "string" || !value || value.length > 256 || value.trim() !== value || (id && id !== value))
      throw Error("modelIdentity");
    id = value;
  }
  function usage(value: unknown) {
    if (receipt || !id) throw Error("duplicateModelUsage");
    receipt = usageReceipt(id, value, protocol === "chat-completions");
  }
  const chat = chatDecoder(streaming, identify, usage, emit, (isComplete) => {
    stopped = true;
    complete = isComplete;
    if (!streaming) terminal = true;
  });
  function responses(event: Event) {
    if (event.type === "response.failed") throw new ProviderFailure("modelFailed");
    if (event.response != null) identify(record(event.response).id);
    if (event.type === "response.output_text.delta" && typeof event.delta === "string") emit(event.delta);
    if (streaming && event.type !== "response.completed" && event.type !== "response.incomplete") return;
    endResponse(streaming ? record(event.response) : event, event.type);
  }
  function endResponse(result: Event, type: unknown) {
    if (streaming && type !== "response." + result.status) throw Error("conflictingModelStatus");
    identify(result.id);
    complete = result.status === "completed";
    if (!complete && result.status !== "incomplete") throw Error("modelIncomplete");
    if (!streaming) responseText(result, emit);
    usage(result.usage);
    terminal = true;
  }
  function accept(data: string) {
    if (data === "[DONE]" && streaming) return done();
    parse(data);
  }
  function done() {
    if (protocol === "chat-completions" && stopped && !terminal) {
      terminal = true;
      return;
    }
    if (protocol === "responses" && terminal) return;
    throw Error("unexpectedModelEnd");
  }
  function parse(data: string) {
    if (terminal) throw Error("lateModelEvent");
    const event = record(JSON.parse(data));
    if (event.error || event.type === "error") throw new ProviderFailure("modelFailed");
    if (protocol === "chat-completions") chat(event);
    else responses(event);
  }
  const frames = modelFrames(streaming, accept);
  return {
    push(chunk: Uint8Array) {
      if (closed) throw Error("modelClosed");
      try {
        frames.push(chunk);
      } catch (error) {
        closed = true;
        throw error;
      }
    },
    finish() {
      if (closed) throw Error("modelClosed");
      closed = true;
      frames.finish();
      if (!terminal || !receipt) throw Error("missingModelReceipt");
      const rejection = !complete ? ("provider_incomplete" as const) : !hasText ? ("provider_empty" as const) : null;
      return { receipt, deliverable: rejection === null, rejection };
    },
  };
}
