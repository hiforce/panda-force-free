import { randomBytes } from "node:crypto";
import { requestsFullAccess, conversationOperation } from "../../../shared/privileged-rpc.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readJsonBody } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import { localRequestIdentity } from "../users/identity.js";
import { passwordSessionToken } from "../security.js";
import type { LoginProtection } from "./service.js";

const sensitive =
  /^\/api\/(?:local-users|security-center|system\/(?:connectors|storage-connections)|cli\/clients|bots\/(?:keys|connections)|publication-(?:connections|accounts)|personal\/creation-media-(?:credentials|executors)|harness-runtimes|search\/connections)(?:\/|$)/;
const path = "/api/personal/login-security";
export async function fresh(protection: LoginProtection | undefined, req: IncomingMessage, conversation = false) {
  const token = passwordSessionToken(req),
    identity = localRequestIdentity(req);
  return !protection || !token || !identity || protection.recent(identity.id, token, conversation ? req : undefined);
}
async function protectedWrite(req: IncomingMessage, path: string) {
  if (req.method === "GET" || req.method === "HEAD") return false;
  if (path === "/api/rpc") {
    const { method, params } = await readJsonBody(req);
    if (!requestsFullAccess(params)) return false;
    return conversationOperation(method)
      ? { conversation: true, operation: String(method) }
      : { conversation: false, operation: "privileged-rpc" };
  }
  const group = sensitive.exec(path);
  if (group) return { conversation: false, operation: group[0].slice(5).replace(/\/$/, "") };
  if (
    /^\/api\/personal\/harness\/conversations(?:\/|$)/.test(path) &&
    path.split("/").filter(Boolean).length <= 5 &&
    ["POST", "PATCH"].includes(req.method ?? "")
  ) {
    const input = await readJsonBody(req, 512 * 1024);
    return input.permissionMode === "full-access"
      ? { conversation: true, operation: req.method === "PATCH" ? "harness-permission" : "harness-create" }
      : false;
  }
  return false;
}
// Only fixed operation names and reason codes are logged. Never log the request or session.
function challenge(res: ServerResponse, reason: string, operation: string) {
  const reference = randomBytes(6).toString("hex").toUpperCase();
  console.info("[login-verification]", JSON.stringify({ at: new Date().toISOString(), reference, operation, reason }));
  respondJson(
    res,
    428,
    { stepUp: true, reason, reference },
    { "x-panda-step-up": "required", "x-panda-step-up-reason": reason, "x-panda-step-up-reference": reference },
  );
}
export async function handleSecurity(
  protection: LoginProtection | undefined,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  login: (name: string, password: string) => Promise<{ user: string } | null>,
) {
  if (!protection) return false;
  if (url.pathname !== path) {
    const scope = await protectedWrite(req, url.pathname);
    if (!scope) return false;
    const token = passwordSessionToken(req),
      identity = localRequestIdentity(req);
    if (!token || !identity) return false;
    const reason = await protection.verificationReason(identity.id, token, scope.conversation ? req : undefined);
    if (!reason) return false;
    challenge(res, reason, scope.operation);
    return true;
  }
  const id = localRequestIdentity(req),
    token = passwordSessionToken(req);
  if (!id || !token || req.headers.authorization) {
    respondJson(res, 403, { error: "auth.requestRejected" });
    return true;
  }
  if (req.method === "GET") respondJson(res, 200, await protection.summary(id.id, token));
  else if (req.method === "POST") {
    const b = await readJsonBody(req, 16384);
    const r = await protection.manage(
      req,
      id.id,
      token,
      b,
      async () => typeof b.password === "string" && (await login(id.username, b.password))?.user === id.id,
    );
    if ("stepUp" in r.data) challenge(res, "security", "login-security");
    else respondJson(res, r.status, r.data);
  } else respondJson(res, 405, {});
  return true;
}
