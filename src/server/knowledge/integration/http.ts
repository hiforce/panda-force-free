import type { RouteContext } from "../../http/router.js";
import { requireWriteOrigin } from "../../http/route-policy.js";
import { RequestBodyError } from "../../http/body.js";
import { respondJson } from "../../http/respond.js";
import { KnowledgeError } from "../../../shared/knowledge/contracts.js";
import { knowledgeId } from "../../../shared/knowledge/primitives.js";
import { KnowledgeTaskError } from "../tasks/contracts.js";
import { DocumentError } from "../../documents/errors.js";

class KnowledgeOriginError extends Error {}

export function knowledgeRoutePolicy(options: { report(error: unknown): void }, mapBodyErrors = true) {
  return {
    guards: [requireWriteOrigin(() => new KnowledgeOriginError("Request origin was rejected"))],
    onError: ({ res }: RouteContext, error: unknown) => {
      if (error instanceof KnowledgeOriginError) return respondJson(res, 403, { code: "forbidden" });
      if (error instanceof KnowledgeTaskError || error instanceof KnowledgeError || error instanceof DocumentError)
        return respondJson(res, error.status, { code: error.code });
      if (mapBodyErrors && error instanceof RequestBodyError)
        return respondJson(res, error.status, { code: "invalidInput" });
      options.report(error);
      respondJson(res, 503, { code: "unavailable" });
    },
  };
}

export function knowledgeQuery(url: URL, name: string) {
  if (url.searchParams.size !== 1 || url.searchParams.getAll(name).length !== 1)
    throw new KnowledgeTaskError("invalidInput");
  return knowledgeId(url.searchParams.get(name));
}
