import type { IncomingMessage } from "node:http";
import type { AccessRules } from "../../shared/security-center.js";
import { localRequestIdentity } from "../auth/users/identity.js";
import { passwordSessionToken } from "../auth/security.js";
import { clientAddressResolver, networkAllows } from "../security/control/network.js";
import type { SecurityPolicy } from "../security/control/policy.js";

const sessions = new Set(["/api/auth/status", "/api/auth/setup", "/api/auth/login", "/api/auth/logout"]);
const activation = new Set(
  [
    "invitation/inspect",
    "invitation/accept",
    "email/inspect",
    "email/confirm",
    "reset/request",
    "reset/verify",
    "reset/inspect",
    "reset/accept",
  ].map((x) => "/api/local-users/" + x),
);
export function ingressKind(path: string) {
  if (sessions.has(path)) return "session";
  if (activation.has(path)) return "activation";
  if (path === "/api/v1/bots" || path.startsWith("/api/v1/bots/")) return "bot";
  if (path === "/api/cli/v1" || path.startsWith("/api/cli/v1/")) return "cli";
  if (path === "/api/publication-accounts/x/callback" || path === "/api/system/storage-connections/google/callback")
    return "oauth";
  if (path === "/api/security-center") return "installation";
  return "authenticated";
}
export function installationSession(req: IncomingMessage) {
  const id = localRequestIdentity(req);
  return !req.headers.authorization && id?.id === "installation" && id.role === "admin"
    ? passwordSessionToken(req)
    : null;
}
export function allowsIdentity(req: IncomingMessage, rules: AccessRules) {
  if (rules.maintenance) return !!installationSession(req);
  return (
    !rules.invitedOnly || Boolean(localRequestIdentity(req) && passwordSessionToken(req) && !req.headers.authorization)
  );
}
export class SecurityIngress {
  readonly address;
  private streams = new Set<{ req: IncomingMessage; close: () => void }>();
  private timer?: ReturnType<typeof setInterval>;
  constructor(
    private readonly policy: SecurityPolicy,
    proxyRanges: string[],
  ) {
    this.address = clientAddressResolver(proxyRanges);
  }
  async rules(req: IncomingMessage) {
    const { access } = await this.policy.snapshot();
    return networkAllows(access, this.address(req)) ? access : null;
  }
  async socket(req: IncomingMessage) {
    const rules = await this.rules(req);
    return !!rules && allowsIdentity(req, rules);
  }
  watch(req: IncomingMessage, close: () => void) {
    const entry = { req, close };
    this.streams.add(entry);
    if (!this.timer) {
      this.timer = setInterval(() => void this.recheck(), 3000);
      this.timer.unref();
    }
    return () => {
      this.streams.delete(entry);
      if (!this.streams.size) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    };
  }
  async recheck() {
    const state = await this.policy.snapshot().catch(() => null);
    for (const { req, close } of this.streams) {
      if (!state || !networkAllows(state.access, this.address(req)) || !allowsIdentity(req, state.access)) close();
    }
  }
}
