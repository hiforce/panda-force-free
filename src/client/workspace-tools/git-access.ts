import type { GitAccess } from "../../shared/connectors/git-access.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { connectorApi, SystemConnectorApiError } from "./connector-api.js";

export async function withGitApproval<T>(repository: string, signal: AbortSignal, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof SystemConnectorApiError) || error.messageId !== "connectors.errorGitEndpoint") throw error;
    const current: GitAccess = await connectorApi.gitAccess(signal);
    if (current.managed) throw error;
    const { endpoint } = await connectorApi.previewEndpoint(repository, signal);
    if (
      current.trusted.includes(endpoint) ||
      !(await confirmAction({
        title: "connectors.gitAccessTitle",
        message: "connectors.gitApproveHint",
        values: { endpoint },
        confirmText: "connectors.gitApprove",
        signal,
      }))
    )
      throw error;
    signal.throwIfAborted();
    await connectorApi.saveGitAccess({ ...current, trusted: [...current.trusted, endpoint] }, signal);
    return run();
  }
}
