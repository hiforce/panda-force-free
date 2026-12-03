import { HttpJsonError, requestJson } from "../core/http-json.js";
import { errorText } from "../i18n/index.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { NativeInput } from "../../shared/data-contracts.js";
import type { CreationSkillSelection } from "../../shared/creation/contracts.js";
import { sessionSkillContext } from "../../shared/session-skills.js";
import { isRecord } from "../../shared/records.js";

/** Freeze each explicit submission independently of subsequent picker edits. */
export async function prepareSessionSkillInput(
  input: readonly NativeInput[],
  selections: readonly CreationSkillSelection[],
  scope: string,
  t: Translate,
) {
  if (!selections.length)
    return [
      ...input,
      {
        type: "text" as const,
        text: sessionSkillContext(
          [],
          "No skills are selected for this message. Earlier skill guidance does not apply to this message; preserve existing documents.",
        ),
      },
    ];
  try {
    const value = await requestJson<unknown>("/api/conversation-skills/capture", {
      method: "POST",
      signal: AbortSignal.timeout(15000),
      body: { id: crypto.randomUUID(), scope, input: JSON.stringify(input), selections },
      error: (_status, payload) => new Error(errorText(payload, t, "skills.unavailable")),
    });
    if (!isRecord(value) || typeof value.context !== "string")
      throw new Error(errorText(value, t, "skills.unavailable"));
    return [...input, { type: "text" as const, text: value.context }];
  } catch (error) {
    if (error instanceof HttpJsonError) throw new Error(t("skills.unavailable"), { cause: error });
    throw error;
  }
}
