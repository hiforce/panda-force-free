import { parseJson, type Route, type RouteContext } from "../../../http/router.js";
import { withRouteOwner, withRoutePolicy } from "../../../http/route-policy.js";
import { respondJson } from "../../../http/respond.js";
import { CreationError } from "../../contracts.js";
import { creationDigest, creationInteger, creationRecord, creationText, creationUuid } from "../../validation.js";
import { localRequestIdentity } from "../../../auth/users/identity.js";
import { MediaExecutorError } from "../../media-executors/contracts.js";
import type { CreationMediaExecutorPort } from "../../media-executors/contracts.js";

const errorStatus: Partial<Record<MediaExecutorError["code"], number>> = {
  invalidInput: 400,
  notFound: 404,
  conflict: 409,
  versionUnavailable: 409,
  authentication: 422,
  rateLimited: 429,
};

class MediaAdministratorRequired extends Error {}

function respondMediaError({ res }: RouteContext, error: unknown) {
  if (error instanceof MediaAdministratorRequired) return respondJson(res, 403, { code: "forbidden" });
  const code =
    error instanceof MediaExecutorError
      ? error.code
      : error instanceof CreationError && error.code === "invalidInput"
        ? "invalidInput"
        : "unavailable";
  respondJson(res, errorStatus[code] ?? 503, { code });
}

export function creationMediaExecutorRoutes(
  service: CreationMediaExecutorPort | undefined,
  owner: (context: RouteContext) => string,
): Route[] {
  const queryless = ({ url }: RouteContext) => {
    if (url.search) throw new MediaExecutorError("invalidInput");
  };
  const requireService = () => {
    if (!service) throw new MediaExecutorError("unavailable");
  };

  const cli = withRoutePolicy(
    [
      {
        path: "/api/personal/creation-media-cli",
        method: ["GET", "POST"],
        guards: [
          ({ req }) => {
            if (localRequestIdentity(req)?.role !== "admin") throw new MediaAdministratorRequired();
          },
          (context) => {
            if (context.req.method === "POST") {
              queryless(context);
              requireService();
            }
          },
          parseJson(2048, "POST"),
        ],
        async handler({ req, res, url, json }) {
          if (req.method === "GET") {
            if (!url.search)
              return respondJson(res, 200, { configured: !!service, packages: (await service?.cliCatalog()) ?? [] });
            if (!service) throw new MediaExecutorError("unavailable");
            const id = creationText(url.searchParams.get("id"), 64);
            const revision = url.searchParams.get("revision");
            if (url.searchParams.size !== 2 || !revision || !/^\d+$/.test(revision))
              throw new MediaExecutorError("invalidInput");
            return respondJson(res, 200, await service.cliInstructions(id, creationInteger(Number(revision))));
          }
          const row = creationRecord(json!, ["id", "revision", "fingerprint"]);
          await service!.registerCli(
            creationText(row.id, 64),
            creationInteger(row.revision),
            creationDigest(row.fingerprint),
            AbortSignal.timeout(15000),
          );
          respondJson(res, 200, { registered: true });
        },
      },
    ],
    { guards: [], onError: respondMediaError },
  );

  const credentials = withRouteOwner(
    [
      {
        path: "/api/personal/creation-media-credentials",
        method: ["POST", "DELETE"],
        guards: [parseJson(16384)],
        async handler({ req, res, json }, actor) {
          if (req.method === "POST") return respondJson(res, 200, await service!.saveCredential(actor, json!));
          const row = creationRecord(json!, ["id", "revision"]);
          await service!.removeCredential(actor, creationUuid(row.id), creationInteger(row.revision));
          respondJson(res, 200, { removed: true });
        },
      },
    ],
    owner,
    { guards: [queryless, requireService], onError: respondMediaError },
  );

  const executors = withRouteOwner(
    [
      {
        path: "/api/personal/creation-media-executors",
        method: ["GET", "POST", "DELETE"],
        guards: [
          ({ req }) => {
            if (req.method !== "GET") requireService();
          },
          parseJson(16384, ["POST", "DELETE"]),
        ],
        async handler({ req, res, json }, actor) {
          if (!service)
            return respondJson(res, 200, { configured: false, presets: [], executors: [], credentials: [] });
          if (req.method === "GET") return respondJson(res, 200, await service.list(actor));
          if (req.method === "POST") return respondJson(res, 200, await service.save(actor, json!));
          const row = creationRecord(json!, ["id", "revision"]);
          await service.remove(actor, creationUuid(row.id), creationInteger(row.revision));
          respondJson(res, 200, { removed: true });
        },
      },
    ],
    owner,
    { guards: [queryless], onError: respondMediaError },
  );
  return [...cli, ...credentials, ...executors];
}
