import { orderedPromptParts } from "../../../ai-core/index.js";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { HarnessError, type HarnessCapabilities } from "../../../shared/harness/contracts.js";
import { recordOrEmpty as acpRecord, textOrEmpty as acpText } from "../../../shared/records.js";
import type { HarnessAgentEmit, HarnessPrompt } from "../ports.js";
import { PlanProgress } from "./plan-progress.js";
import { AcpThoughtProgress } from "./acp-thought-progress.js";

export { acpRecord, acpText };

/** Keep protocol permission IDs and engine activity out of portable conversation history. */
export class AcpTurnEvents {
  private readonly permissions = new Map<string, { options: Set<string>; resolve(value: unknown): void }>();

  private readonly plans = new PlanProgress();
  private readonly planTools = new Set<string>();
  private readonly thoughts?: AcpThoughtProgress;

  constructor(visibleThoughts = false) {
    if (visibleThoughts) this.thoughts = new AcpThoughtProgress();
  }

  finishThoughts(status: "complete" | "error") {
    return this.thoughts?.finish(status);
  }

  async update(update: Record<string, unknown>, emit: HarnessAgentEmit) {
    const kind = update.sessionUpdate;
    if (kind === "agent_thought_chunk") {
      const content = acpRecord(update.content);
      const thought = content.type === "text" ? acpText(content.text) : "";
      if (this.thoughts && thought) await this.thoughts.append(thought, emit);
      else if (!this.thoughts?.active) await emit({ type: "activity" });
    } else if (kind === "agent_message_chunk" && acpRecord(update.content).type === "text") {
      await this.finishThoughts("complete");
      const messageId = acpText(update.messageId);
      await emit({ type: "text", text: acpText(acpRecord(update.content).text), ...(messageId ? { messageId } : {}) });
    } else if (kind === "plan") {
      const plan = this.plans.read(update.entries);
      if (plan) {
        await this.finishThoughts("complete");
        await emit(plan);
      }
    } else if (kind === "tool_call" || kind === "tool_call_update") {
      await this.finishThoughts("complete");
      await this.tool(update, emit);
    }
  }
  private async tool(update: Record<string, unknown>, emit: HarnessAgentEmit) {
    const id = acpText(update.toolCallId);
    if (update.name === "update_steps" && update.status !== "failed") {
      const steps = acpRecord(update.rawInput).steps;
      if (Array.isArray(steps) && steps.length) {
        const plan = this.plans.read(steps);
        if (plan) await emit(plan);
        if (id) this.planTools.add(id);
        return;
      }
    }
    if (update.sessionUpdate === "tool_call_update" && this.planTools.has(id) && update.status !== "failed") return;
    const toolKind = update.kind;
    const status = update.status === "completed" ? "complete" : update.status === "failed" ? "error" : "running";
    await emit({
      type: "tool",
      ...(toolKind === "read" || toolKind === "search" || toolKind === "execute" || toolKind === "edit"
        ? { toolKind }
        : {}),
      id: acpText(update.toolCallId),
      name: acpText(update.title) || acpText(update.kind) || "tool",
      status,
    });
  }

  async request(
    method: string,
    params: Record<string, unknown>,
    sessionId: string | undefined,
    emit: HarnessAgentEmit | null,
  ) {
    if (method !== "session/request_permission") throw new HarnessError("capabilityUnavailable");
    if (!emit || this.permissions.size >= 16 || params.sessionId !== sessionId)
      return { outcome: { outcome: "cancelled" } };
    const options = (Array.isArray(params.options) ? params.options : [])
      .map(acpRecord)
      .filter((value) => typeof value.optionId === "string" && value.optionId)
      .map((value) => ({ id: acpText(value.optionId), name: acpText(value.name), kind: acpText(value.kind) }));
    if (!options.length) return { outcome: { outcome: "cancelled" } };
    await this.finishThoughts("complete");
    const id = randomUUID();
    const response = new Promise<unknown>((resolve) =>
      this.permissions.set(id, { resolve, options: new Set(options.map((option) => option.id)) }),
    );
    try {
      await emit({ type: "permission", id, title: acpText(acpRecord(params.toolCall).title) || "tool", options });
    } catch (error) {
      if (this.permissions.has(id)) this.respond(id, null);
      throw error;
    }
    return response;
  }

  respond(id: string, optionId: string | null) {
    const pending = this.permissions.get(id);
    if (!pending) throw new HarnessError("notFound", 404);
    if (optionId !== null && !pending.options.has(optionId)) throw new HarnessError("invalidInput");
    this.permissions.delete(id);
    pending.resolve({ outcome: optionId === null ? { outcome: "cancelled" } : { outcome: "selected", optionId } });
  }

  cancelPermissions() {
    this.plans.reset();
    this.planTools.clear();
    for (const id of this.permissions.keys()) this.respond(id, null);
  }
}

export async function acpPrompt(
  input: Pick<HarnessPrompt, "text" | "attachments" | "visualEvidence">,
  capabilities: HarnessCapabilities,
) {
  const prompt: Array<Record<string, unknown>> = [];
  for (const part of orderedPromptParts(input)) {
    if (part.type === "text") {
      prompt.push({ type: "text", text: part.text });
      continue;
    }
    if (part.type === "evidence") {
      if (capabilities.imageInput)
        prompt.push({ type: "image", mimeType: part.image.mimeType, data: part.image.base64 });
      continue;
    }
    const attachment = part.attachment;
    if (part.type === "image" && capabilities.imageInput) {
      if (attachment.bytes > 2 * 1024 * 1024) throw new HarnessError("invalidInput", 413);
      const data = await readFile(attachment.path);
      prompt.push({ type: "image", mimeType: attachment.mimeType, data: data.toString("base64") });
    } else if (part.type === "file" && capabilities.fileInput) {
      prompt.push({
        type: "resource_link",
        uri: pathToFileURL(attachment.path).href,
        name: attachment.name,
        mimeType: attachment.mimeType,
      });
    } else throw new HarnessError("capabilityUnavailable", 409);
  }
  return prompt;
}
