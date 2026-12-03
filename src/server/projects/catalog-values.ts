import type { MessageId } from "../../shared/i18n/messages.js";
import { errorPayload } from "../i18n/error-payload.js";

export class ProjectError extends Error {
  constructor(
    readonly status: number,
    readonly messageId: MessageId,
  ) {
    const payload = errorPayload(messageId);
    super(payload.error);
  }
}

export function projectFields(input: unknown) {
  if (!input || typeof input !== "object") throw new ProjectError(400, "projects.errorInvalidProjectDetails");
  const fields = input as Record<string, unknown>;
  const name = typeof fields.name === "string" ? fields.name.trim() : "";
  const code = typeof fields.code === "string" ? fields.code.trim().toLowerCase() : "";
  const description = fields.description ?? "";
  if (!name || name.length > 100) throw new ProjectError(400, "projects.errorProjectNameMustContain1100Characters");
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(code))
    throw new ProjectError(400, "projects.errorProjectCodeMustContain264LettersNumbersHyphensOrUnderscores");
  if (typeof description !== "string" || description.length > 2000)
    throw new ProjectError(400, "projects.errorProjectDescriptionMustBe2000CharactersOrFewer");
  return { name, code, description: description.trim() };
}
