import type { GitAccess } from "../../shared/connectors/git-access.js";
import {
  systemConnectorsPath,
  type ContainerPublicKey,
  type ConnectorCatalog,
  type ConnectorMutation,
  type ConnectorView,
  type GitWorkspaceAccess,
  type GitWorkspaceBindingView,
  type ProjectGitCatalog,
  type ProjectGitCheckoutJob,
} from "../../shared/connectors/contracts.js";
import { isRecord } from "../../shared/records.js";
import { isMessageId } from "../../shared/i18n/message-id.js";
import type { MessageId } from "../../shared/i18n/messages.js";
import { requestJson } from "../core/http-json.js";

export class SystemConnectorApiError extends Error {
  constructor(readonly messageId: MessageId) {
    super(messageId);
  }
}
function request<T>(path: string, method: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  return requestJson<T>(systemConnectorsPath + path, {
    method,
    body,
    cache: "no-store",
    signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(25000)]),
    error(_status, payload) {
      const detail = isRecord(payload) && isRecord(payload.error) ? payload.error : {};
      const message = detail.messageId;
      return new SystemConnectorApiError(
        isMessageId(message) && message.startsWith("connectors.") ? message : "connectors.errorUnavailable",
      );
    },
  });
}
const projectGitPath = (project: string) => "/projects/" + encodeURIComponent(project) + "/git";
export const connectorApi = {
  gitAccess: (signal: AbortSignal) => request<GitAccess>("/git-access", "GET", undefined, signal),
  saveGitAccess: (value: GitAccess, signal: AbortSignal) => request<GitAccess>("/git-access", "PATCH", value, signal),
  previewEndpoint: (repository: string, signal: AbortSignal) =>
    request<{ endpoint: string }>("/git-access", "POST", { repository }, signal),
  repositories: (project: string, signal?: AbortSignal) =>
    request<ProjectGitCatalog>(projectGitPath(project) + "/repositories", "GET", undefined, signal),
  forgetRepository: (project: string, id: string, signal?: AbortSignal) =>
    request(projectGitPath(project) + "/repositories/" + encodeURIComponent(id), "DELETE", {}, signal),
  projectGit: (project: string, signal?: AbortSignal) =>
    request<ProjectGitCatalog>(projectGitPath(project), "GET", undefined, signal),
  startProjectGit: (
    project: string,
    input: {
      id: string;
      connectorId: string;
      localKey?: { hostKey: string; fingerprint: string; identityPin: string };
      operation?: ProjectGitCheckoutJob["operation"];
      repository?: string;
      directoryName?: string;
      access: GitWorkspaceAccess;
    },
    signal?: AbortSignal,
  ) => request<ProjectGitCheckoutJob>(projectGitPath(project), "POST", input, signal),
  projectGitStatus: (project: string, id: string, signal?: AbortSignal) =>
    request<ProjectGitCheckoutJob>(
      projectGitPath(project) + "/jobs/" + encodeURIComponent(id),
      "GET",
      undefined,
      signal,
    ),
  removeProjectGit: (project: string, binding: GitWorkspaceBindingView, signal?: AbortSignal) =>
    request<{ removed: boolean; binding?: GitWorkspaceBindingView }>(
      projectGitPath(project) + "/bindings/" + encodeURIComponent(binding.id),
      "DELETE",
      { revision: binding.revision },
      signal,
    ),

  containerKey: (create: boolean, signal: AbortSignal) =>
    request<{ key: ContainerPublicKey | null }>(
      "/container-ssh-key",
      create ? "POST" : "GET",
      create ? {} : undefined,
      signal,
    ),
  observeHost: (repository: string, signal?: AbortSignal) =>
    request<{ hostKey: string; fingerprint: string }>("/ssh-host-key", "POST", { repository }, signal),
  catalog: (signal?: AbortSignal) => request<ConnectorCatalog>("", "GET", undefined, signal),
  save: (input: ConnectorMutation, signal?: AbortSignal) =>
    request<ConnectorView>(
      input.revision ? "/" + encodeURIComponent(input.id) : "",
      input.revision ? "PATCH" : "POST",
      input,
      signal,
    ),
  test: (item: ConnectorView, signal?: AbortSignal) =>
    request<ConnectorView>("/" + encodeURIComponent(item.id) + "/test", "POST", { revision: item.revision }, signal),
  setEnabled: (item: ConnectorView, signal?: AbortSignal) =>
    request<ConnectorView>(
      "/" + encodeURIComponent(item.id) + "/enabled",
      "PATCH",
      { revision: item.revision, enabled: !item.enabled },
      signal,
    ),
  remove: (item: ConnectorView, signal?: AbortSignal) =>
    request<{ removed: true }>("/" + encodeURIComponent(item.id), "DELETE", { revision: item.revision }, signal),
};
