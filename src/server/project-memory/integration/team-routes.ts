import { HarnessError } from "../../../shared/harness/contracts.js";
import { respondJson } from "../../http/respond.js";
import type { MemoryProjectRequest, MemoryProjectRoutesOptions } from "./route-contracts.js";
import { readJsonBody } from "../../http/body.js";
import { matchesCookieMutationOrigin } from "../../auth/origin.js";
import { errorCode, errorStatus } from "../../../shared/errors.js";

export function teamRoutes(options: Pick<MemoryProjectRoutesOptions, "memory" | "authorize">) {
  return async ({ context, principal, projectId, id }: MemoryProjectRequest): Promise<void> => {
    const teamRead = context.req.method === "GET";
    if (teamRead && !id) {
      const canPublish =
        principal.administrator &&
        (await options.authorize(principal.owner, projectId, "contribute").then(
          () => true,
          (error) => {
            if (["forbidden", "notFound"].includes(errorCode(error)) || [403, 404].includes(errorStatus(error)))
              return false;
            throw error;
          },
        ));
      respondJson(context.res, 200, await options.memory.teamView(principal.owner, projectId, canPublish));
      return;
    }
    if (!id || context.req.method !== "POST") throw new HarnessError("notFound", 404);
    if (!matchesCookieMutationOrigin(context.req)) throw new HarnessError("forbidden", 403);
    const input = await readJsonBody(context.req, 4096);
    if (input.action !== "withdraw") {
      if (!principal.administrator) throw new HarnessError("forbidden", 403);
      await options.authorize(principal.owner, projectId, "contribute");
    }
    if (input.action === "preview") {
      respondJson(context.res, 200, await options.memory.team.preview(principal.owner, projectId, id));
      return;
    }
    if (input.action === "publish" && typeof input.token === "string" && /^[a-f0-9]{64}$/u.test(input.token)) {
      respondJson(context.res, 200, await options.memory.team.publish(principal.owner, projectId, id, input.token));
      return;
    }
    if (input.action === "withdraw" && Number.isSafeInteger(input.revision) && Number(input.revision) > 0) {
      respondJson(
        context.res,
        200,
        await options.memory.team.withdraw(principal.owner, projectId, id, Number(input.revision)),
      );
      return;
    }
    throw new HarnessError("invalidInput");
  };
}
