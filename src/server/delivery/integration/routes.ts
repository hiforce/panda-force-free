import type { AwaitableStore } from "../../../shared/async-store.js";
import { RemoteFileError } from "../../../shared/connections/remote-files.js";
import { SiteBuildError } from "../../builds/errors.js";
import type { SftpHostTrust } from "../../connections/adapters/sftp-trust.js";
import { CredentialError } from "../../security/crypto/errors.js";
import { ConnectionError } from "../../connections/errors.js";
import type { ConnectionSecretService } from "../../connections/secret-service.js";
import type { ConnectionService } from "../../connections/service.js";
import { connectionId, connectionVersion } from "../../connections/validation.js";
import { DocumentError } from "../../documents/errors.js";
import { respondJson } from "../../http/respond.js";
import { parseJson, type Route, type RouteContext, type RouteGuard } from "../../http/router.js";
import { localizedRouteError, requireWriteOrigin, withRouteOwner, type OwnedRoute } from "../../http/route-policy.js";
import { DeliveryError } from "../errors.js";
import type { SitePublicationWorkflows } from "../service.js";
const publicationPolicy = {
  guards: [requireWriteOrigin(() => new DeliveryError("crossOrigin", 403))],
  onError: localizedRouteError({
    classify(error) {
      if (error instanceof CredentialError || error instanceof RemoteFileError)
        return {
          status: 409,
          messageId: `connections.${error instanceof RemoteFileError && error.code === "notFound" ? "notFoundRemote" : error.code}`,
        };
      if (error instanceof ConnectionError || error instanceof DeliveryError)
        return {
          status: error.status,
          messageId: `${error instanceof ConnectionError ? "connections" : "delivery"}.${error.code}`,
        };
      if (error instanceof DocumentError || error instanceof SiteBuildError)
        return {
          status: error.status,
          messageId: error.status === 404 ? "delivery.notFound" : "delivery.sourceUnavailable",
        };
    },
    invalidBody: { messageId: "delivery.invalidInput" },
    fallback: { status: 503, messageId: "delivery.unavailable" },
    report: () => console.warn("[publication] Request could not be completed"),
  }),
};

const publicationConnectionId = (url: URL) => connectionId(url.searchParams.get("id"));

// A malformed target must be rejected even when the request body cannot be read.
const requireConnectionId: RouteGuard = ({ url }) => {
  publicationConnectionId(url);
};

function publicationConfirmation(input: Record<string, unknown>) {
  const { fingerprint } = input;
  if (typeof fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new DeliveryError("invalidInput");
  return { fingerprint, id: connectionId(input.id) };
}

export function publicationRoutes(
  connections: AwaitableStore<ConnectionService>,
  credentials: AwaitableStore<ConnectionSecretService>,
  trust: AwaitableStore<SftpHostTrust>,
  publications: Pick<
    SitePublicationWorkflows,
    "list" | "detail" | "prepare" | "publish" | "cancel" | "reconcile" | "recover"
  >,
  owner: (context: RouteContext) => string,
): Route[] {
  const routes: OwnedRoute[] = [
    {
      path: "/api/publication-connections/roots",
      method: "GET",
      handler: async ({ res }) => respondJson(res, 200, { roots: await connections.roots() }),
    },
    {
      path: "/api/publication-connections",
      method: ["GET", "POST"],
      guards: [parseJson(8192, "POST")],
      handler: async ({ req, res, url, json }, actor) => {
        if (req.method === "GET")
          return respondJson(res, 200, {
            connections: await connections.list(actor, connectionId(url.searchParams.get("project"))),
          });
        respondJson(res, 201, { connection: await connections.create(actor, json!) });
      },
    },
    {
      path: "/api/publication-connections/detail",
      method: ["GET", "PUT"],
      guards: [requireConnectionId, parseJson(4096, "PUT")],
      handler: async ({ req, res, url, json }, actor) => {
        const connection =
          req.method === "GET"
            ? (await connections.owned(actor, publicationConnectionId(url))).connection
            : await connections.update(actor, publicationConnectionId(url), json!);
        respondJson(res, 200, { connection });
      },
    },
    {
      path: "/api/publication-connections/credentials",
      method: "PUT",
      guards: [requireConnectionId, parseJson(64 * 1024)],
      handler: async ({ res, url, json }, actor) =>
        respondJson(res, 200, {
          connection: await credentials.write(actor, publicationConnectionId(url), json!),
        }),
    },
    {
      path: "/api/publication-connections/trust",
      method: "PUT",
      guards: [requireConnectionId, parseJson(4096)],
      handler: async ({ res, url, json }, actor) =>
        respondJson(res, 200, { connection: await trust.replace(actor, publicationConnectionId(url), json!) }),
    },
    {
      path: "/api/publication-connections/test",
      method: "POST",
      guards: [requireConnectionId, parseJson(4096)],
      handler: async ({ res, url, json }, actor) =>
        respondJson(
          res,
          200,
          await connections.test(actor, publicationConnectionId(url), connectionVersion(json!.version)),
        ),
    },
    {
      path: "/api/site-publications",
      method: ["GET", "POST"],
      guards: [parseJson(4096, "POST")],
      handler: async ({ req, res, url, json }, actor) => {
        if (req.method === "GET")
          return respondJson(res, 200, {
            publications: await publications.list(
              actor,
              connectionId(url.searchParams.get("space")),
              url.searchParams.has("project") ? connectionId(url.searchParams.get("project")) : undefined,
            ),
          });
        respondJson(res, 201, { publication: await publications.prepare(actor, json!) });
      },
    },
    {
      path: "/api/site-publications/detail",
      method: "GET",
      handler: async ({ res, url }, actor) =>
        respondJson(res, 200, { publication: await publications.detail(actor, publicationConnectionId(url)) }),
    },
    {
      path: "/api/site-publications/publish",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const { id, fingerprint } = publicationConfirmation(json!);
        respondJson(res, 202, {
          publication: await publications.publish(actor, id, fingerprint),
        });
      },
    },
    {
      path: "/api/site-publications/reconcile",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) =>
        respondJson(res, 202, {
          publication: await publications.reconcile(actor, connectionId(json!.id)),
        }),
    },
    {
      path: "/api/site-publications/recover",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) => {
        const { id, fingerprint } = publicationConfirmation(json!);
        respondJson(res, 202, {
          publication: await publications.recover(actor, id, fingerprint),
        });
      },
    },
    {
      path: "/api/site-publications/cancel",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }, actor) =>
        respondJson(res, 200, {
          publication: await publications.cancel(actor, connectionId(json!.id)),
        }),
    },
  ];
  return withRouteOwner(routes, owner, publicationPolicy);
}
