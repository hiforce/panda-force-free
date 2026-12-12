import { isRecord } from "./records.js";
export function requestsFullAccess(params: unknown) {
  if (!isRecord(params)) return false;
  return (
    params.sandbox === "danger-full-access" ||
    (isRecord(params.sandboxPolicy) && params.sandboxPolicy.type === "dangerFullAccess") ||
    params.permissionMode === "full-access" ||
    params.permissions === "full-access"
  );
}

/** Only conversation operations can reuse a verified browser session. */
export function conversationOperation(method: unknown) {
  return (
    method === "thread/start" ||
    method === "thread/resume" ||
    method === "thread/fork" ||
    method === "turn/start" ||
    method === "turn/steer"
  );
}
