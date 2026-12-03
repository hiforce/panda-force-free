import type { SourceStageView } from "../../shared/packages/stages/contracts.js";
import { SourceApiError, sourceFileDigest, type sourceImportApi } from "./api.js";

type SubmissionApi = Pick<ReturnType<typeof sourceImportApi>, "submit" | "upload" | "task">;

/** Retries of unchanged input reuse the reservation ID for the lifetime of the open dialog. */
export class SourceSubmission {
  private attempt?: { key: string; id: string };

  constructor(private readonly api: SubmissionApi) {}

  private reserve(input: unknown) {
    const key = JSON.stringify(input);
    if (this.attempt?.key !== key) this.attempt = { key, id: crypto.randomUUID() };
    return this.api.submit(this.attempt.id, input);
  }

  github(input: { repository: string; ref: string | null; root: string }) {
    return this.reserve({ source: { kind: "github", ...input } });
  }

  async upload(
    file: File | undefined,
    {
      limit,
      resumeId,
      signal,
      reserved,
    }: {
      limit: number;
      resumeId: string | null;
      signal: AbortSignal;
      reserved(task: SourceStageView): void;
    },
  ) {
    if (!file) throw new SourceApiError(400, { messageId: "sources.chooseSource" });
    if (!resumeId && file.size > limit)
      throw new SourceApiError(413, { messageId: "sources.fileTooLarge", messageArgs: { bytes: limit } });
    const sha256 = await sourceFileDigest(file);
    signal.throwIfAborted();
    const task = resumeId
      ? await this.api.task(resumeId)
      : await this.reserve({ source: { kind: "zip-upload", name: file.name, bytes: file.size, sha256 } });
    const source = task.request.source;
    if (resumeId && (source.kind !== "zip-upload" || source.bytes !== file.size || source.sha256 !== sha256))
      throw new SourceApiError(409, { messageId: "sources.sourceChanged" });
    reserved(task);
    // Complete an already accepted upload even if its dialog closes.
    return task.state === "reserved" ? this.api.upload(task, file) : task;
  }
}
