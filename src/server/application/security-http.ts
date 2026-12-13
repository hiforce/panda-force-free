import { requestLocale } from "../i18n/request-locale.js";
import type { SecurityOverview } from "../../shared/security-center.js";
import { matchesCookieMutationOrigin } from "../auth/origin.js";
import { localRequestIdentity } from "../auth/users/identity.js";
import { readJsonBody, RequestBodyError } from "../http/body.js";
import { respondJson } from "../http/respond.js";
import type { RouteContext } from "../http/router.js";
import type { Admission } from "../security/control/admission.js";
import { installationSession, type SecurityIngress } from "../auth/security-ingress.js";
import type { SecurityPolicy } from "../security/control/policy.js";
import { commandOf, ControlFailure } from "../security/control/validation.js";

export function securityEndpoint(
  policy: SecurityPolicy,
  admission: Admission,
  ingress: SecurityIngress,
  inventory: (owner: string) => Promise<Pick<SecurityOverview, "assets" | "unavailable" | "users">>,
) {
  return async ({ req, res, url }: RouteContext) => {
    if (url.pathname !== "/api/security-center") return false;
    const send = (status: number, result: object) =>
      respondJson(res, status, result, { "cache-control": "private, no-store", "x-content-type-options": "nosniff" });
    try {
      const session = installationSession(req),
        actor = localRequestIdentity(req)?.owner;
      if (!session || !actor || !matchesCookieMutationOrigin(req)) throw new ControlFailure("denied", 403);
      const address = ingress.address(req);
      if (req.method === "GET") {
        const state = await policy.snapshot();
        const overview: SecurityOverview = {
          ...state,
          spending: await admission.ledger?.overview(),
          ...(await inventory(actor)),
          addressKnown: !!address,
          events: state.events.map(({ at, action, target }) => ({ at, action, target })),
        };
        send(200, overview);
      } else if (req.method === "POST") {
        const data = await readJsonBody(req, 8192);
        if (
          !data ||
          Object.keys(data).length !== 2 ||
          typeof data.revision !== "number" ||
          !Number.isSafeInteger(data.revision)
        )
          throw new ControlFailure("invalid", 400);
        if (data.spending !== undefined && admission.ledger) {
          await admission.ledger.change(data.spending, data.revision, actor, requestLocale(req));
          send(200, { saved: true });
          return true;
        }
        const command = commandOf(data.command);
        if (command.action === "assign" && !(await inventory(actor)).assets.some((a) => a.source === command.source))
          throw new ControlFailure("invalid", 400);
        if (command.action === "pause" && command.target.scope !== "global") {
          const { scope, id } = command.target;
          if (scope === "account") {
            if (!(await policy.snapshot()).assignments.some((a) => a.account === id))
              throw new ControlFailure("invalid", 400);
          } else {
            const { users, assets } = await inventory(actor);
            if (
              !(scope === "user" ? users.some((u) => u.id === id) : assets.some((a) => a.kind === scope && a.id === id))
            )
              throw new ControlFailure("invalid", 400);
          }
        }
        const result = await policy.change(data.revision, command, { session, actor, address });
        await Promise.all([admission.refresh(), ingress.recheck()]);
        send(200, result);
      } else send(405, { error: "invalid" });
    } catch (e) {
      if (e instanceof ControlFailure) send(e.status, { error: e.code });
      else if (e instanceof RequestBodyError) send(e.status, { error: "invalid" });
      else send(503, { error: "unavailable" });
    }
    return true;
  };
}
