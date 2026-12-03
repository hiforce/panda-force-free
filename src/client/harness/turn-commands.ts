import { isRecord } from "../../shared/records.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { runtimeRequest } from "../runtime-access/request.js";
import { conversationsPath } from "./api.js";

/** Translation of the shared composer input and stable identities for uncertain run or steer deliveries. */
export class HarnessTurnCommands {
  private readonly requests = new Map<string, string>();

  constructor(
    private readonly t: Translate,
    private readonly api: ReturnType<typeof runtimeRequest>,
  ) {}

  async send(id: string, params: Record<string, unknown>, steering: boolean) {
    const input = this.input(params.input);
    const clientId = String(params.clientUserMessageId || crypto.randomUUID());
    if (!this.requests.has(clientId)) this.requests.set(clientId, crypto.randomUUID());
    const result = await this.api<{ runId: string }>(
      `${conversationsPath}/${id}/${steering ? "steer" : "runs"}`,
      "POST",
      {
        requestId: this.requests.get(clientId),
        clientId,
        ...input,
        ...(steering
          ? { expectedTurnId: params.expectedTurnId }
          : { model: params.model || null, effort: params.effort || null }),
      },
      undefined,
      steering,
    );
    return { turn: { id: result.runId, status: "inProgress", items: [] } };
  }

  private input(value: unknown) {
    if (!Array.isArray(value)) throw Error(this.t("harness.errorInvalidInput"));
    const text: string[] = [];
    const attachmentIds: string[] = [];
    const attachedFile = /^Attached file: ".*"\n([^\n]+)$/gm;
    for (const item of value) {
      if (!isRecord(item)) throw Error(this.t("harness.errorInvalidInput"));
      if (item.type === "text" && typeof item.text === "string") {
        for (const match of item.text.matchAll(attachedFile)) attachmentIds.push(this.materialId(match[1]!));
        text.push(item.text.replace(attachedFile, "").trim());
      } else if (item.type === "localImage" && typeof item.path === "string") attachmentIds.push(item.path);
      else if (
        item.type === "image" &&
        typeof item.url === "string" &&
        /^(https:\/\/|\/api\/chat-materials\/original\?)/i.test(item.url)
      )
        attachmentIds.push(this.materialId(item.url));
      else throw Error(this.t("harness.errorCapabilityUnavailable"));
    }
    return { text: text.join("\n\n"), attachmentIds };
  }

  private materialId(value: string) {
    const url = new URL(value, location.origin);
    if (url.origin !== location.origin || url.pathname !== "/api/chat-materials/original") return value;
    const id = url.searchParams.get("id");
    if (id && /^[a-f0-9-]{36}$/.test(id)) return `material:${id}`;
    throw Error(this.t("harness.errorInvalidInput"));
  }
}
