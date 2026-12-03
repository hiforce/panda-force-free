import { reportDiagnostic } from "../../../shared/diagnostics.js";
import { withRoutePolicy } from "../../http/route-policy.js";
import { respondError, respondJson } from "../../http/respond.js";
import { parseJson, type Route, type RouteContext } from "../../http/router.js";
import { requestLocale } from "../../i18n/request-locale.js";
import type { AdministratorEmailBinding } from "./binding.js";
import { AccountError, type LocalUserRepository } from "./contracts.js";
import { localRequestIdentity } from "./identity.js";
import type { MemberInvitations } from "./invitations.js";
import type { LocalAccountMail } from "./mail.js";
import { memberFields, memberId } from "./records.js";
import type { LocalAccounts } from "./service.js";

function accountRequestError({ res }: RouteContext, error: unknown) {
  if (!(error instanceof AccountError) || error.code === "unavailable") reportDiagnostic("local-users.request", error);
  const failure = error instanceof AccountError ? error : new AccountError("unavailable", 503);
  respondError(res, failure.status, failure);
}

function requirePrincipal(administrator: boolean) {
  return ({ req }: RouteContext) => {
    const principal = localRequestIdentity(req);
    if (!principal || (administrator && principal.role !== "admin")) throw new AccountError("forbidden", 403);
  };
}

export function localAccountRoutes(options: {
  repository: LocalUserRepository;
  binding: AdministratorEmailBinding;
  mail: LocalAccountMail;
  accounts: LocalAccounts;
  invite(input: Record<string, unknown>, locale: string): ReturnType<MemberInvitations["invite"]>;
  invitations(): Promise<MemberInvitations>;
  deliver(): Promise<void | null>;
}) {
  const members: Route[] = [
    {
      path: "/api/local-users/self",
      method: "GET",
      async handler({ req, res }) {
        const principal = localRequestIdentity(req)!;
        const identity =
          principal.id === "installation"
            ? await options.binding.view()
            : { email: principal.username, verifiedAt: true };
        respondJson(res, 200, {
          id: principal.id,
          username: principal.username,
          role: principal.role,
          ...identity,
          smtpConfigured: Boolean((await options.repository.settings()).smtp),
        });
      },
    },
    {
      path: "/api/local-users/password",
      method: "POST",
      guards: [
        ({ req }) => {
          if (localRequestIdentity(req)!.id === "installation") throw new AccountError("useEmailReset", 409);
        },
        parseJson(8192),
      ],
      async handler({ req, res, json }) {
        respondJson(res, 200, await options.accounts.changePassword(localRequestIdentity(req)!.id, json!));
      },
    },
  ];
  const administrators: Route[] = [
    {
      path: "/api/local-users/mail",
      method: ["GET", "PUT"],
      guards: [parseJson(32768, "PUT")],
      async handler({ req, res, json }) {
        const result =
          req.method === "GET"
            ? await options.mail.overview()
            : await options.mail.save(json!, AbortSignal.timeout(30000));
        respondJson(res, 200, result);
      },
    },
    {
      path: "/api/local-users/email",
      method: "POST",
      guards: [
        ({ req }) => {
          if (localRequestIdentity(req)!.id !== "installation") throw new AccountError("forbidden", 403);
        },
        parseJson(4096),
      ],
      async handler({ req, res, json }) {
        respondJson(res, 202, await options.binding.issue(json!, requestLocale(req)));
        void options.deliver();
      },
    },
    {
      path: "/api/local-users",
      method: ["GET", "POST"],
      guards: [parseJson(4096, "POST")],
      async handler({ req, res, json }) {
        if (req.method === "GET") return respondJson(res, 200, await options.accounts.list());
        const user = await options.invite(json!, requestLocale(req));
        respondJson(res, 202, { user });
      },
    },
    {
      path: "/api/local-users/update",
      method: "POST",
      guards: [parseJson(4096)],
      async handler({ req, res, json }) {
        const input = memberFields(json!, ["id", "revision", "role", "enabled"]);
        if (input.id === localRequestIdentity(req)!.id) throw new AccountError("selfChange", 409);
        const { id, ...fields } = input;
        respondJson(res, 200, { user: await options.accounts.update(id, fields) });
      },
    },
    {
      path: "/api/local-users/resend",
      method: "POST",
      guards: [parseJson(4096)],
      async handler({ res, json }) {
        const input = memberFields(json!, ["id", "revision", "operationId"]);
        const service = await options.invitations();
        const user = await service.resend(memberId(input.id), Number(input.revision), String(input.operationId));
        respondJson(res, 202, { user });
        void options.deliver();
      },
    },
  ];
  return [
    ...withRoutePolicy(members, { guards: [requirePrincipal(false)], onError: accountRequestError }),
    ...withRoutePolicy(administrators, { guards: [requirePrincipal(true)], onError: accountRequestError }),
  ];
}
