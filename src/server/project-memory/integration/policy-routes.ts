import { HarnessError } from "../../../shared/harness/contracts.js";
import { respondJson } from "../../http/respond.js";
import type { MemoryProjectRequest, MemoryProjectRoutesOptions } from "./route-contracts.js";
import { readJsonBody } from "../../http/body.js";
import { matchesCookieMutationOrigin } from "../../auth/origin.js";
import { isRecord } from "../../../shared/records.js";
import type { MemoryModelPolicy } from "../../../shared/project-memory/contracts.js";

function modelPolicy(input: unknown): MemoryModelPolicy | undefined {
  if (input === undefined) return;
  if (!isRecord(input) || typeof input.enabled !== "boolean") throw new HarnessError("invalidInput");
  const selection = input.selection;
  if (selection === null) return { enabled: input.enabled, selection: null };
  if (
    !isRecord(selection) ||
    typeof selection.runtimeId !== "string" ||
    !/^[a-zA-Z0-9-]{1,64}$/u.test(selection.runtimeId) ||
    typeof selection.model !== "string" ||
    selection.model.length > 200 ||
    typeof selection.effort !== "string" ||
    selection.effort.length > 64
  )
    throw new HarnessError("invalidInput");
  return {
    enabled: input.enabled,
    selection: { runtimeId: selection.runtimeId, model: selection.model, effort: selection.effort },
  };
}

export function policyRoutes(options: Pick<MemoryProjectRoutesOptions, "memory" | "authorize">) {
  return async ({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> => {
    if (action === "memory-index" && !id && context.req.method === "POST") {
      respondJson(context.res, 202, await options.memory.indexes.rebuild(principal.owner, projectId));
      return;
    }
    if (action === "memory-model-review" && !id && context.req.method === "GET") {
      respondJson(context.res, 200, {
        reviews: await options.memory.organization.modelReviews(principal.owner, projectId),
      });
      return;
    }
    if (action === "memory-language" && !id) {
      if (context.req.method === "GET") {
        respondJson(context.res, 200, await options.memory.policies.projectLanguage(principal.owner, projectId));
        return;
      }
      if (context.req.method !== "PATCH") throw new HarnessError("notFound", 404);
      await options.authorize(principal.owner, projectId, "contribute");
      if (!matchesCookieMutationOrigin(context.req)) throw new HarnessError("forbidden", 403);
      const input = await readJsonBody(context.req, 1024);
      respondJson(
        context.res,
        200,
        await options.memory.policies.setProjectLanguage(principal.owner, projectId, input.revision, input.language),
      );
      return;
    }
    if (action === "memory-policy" && !id && context.req.method !== "POST") {
      if (context.req.method === "GET") {
        respondJson(context.res, 200, await options.memory.policies.policy(principal.owner, projectId));
        return;
      }
      const input = await readJsonBody(context.req, 8192);
      if (
        !Number.isSafeInteger(input.revision) ||
        typeof input.write !== "boolean" ||
        typeof input.recall !== "boolean" ||
        (input.assistantSummaries !== undefined && typeof input.assistantSummaries !== "boolean")
      )
        throw new HarnessError("invalidInput");
      respondJson(
        context.res,
        200,
        await options.memory.policies.configure(principal.owner, projectId, {
          revision: Number(input.revision),
          write: input.write,
          recall: input.recall,
          assistantSummaries: input.assistantSummaries,
          model: modelPolicy(input.model),
        }),
      );
      return;
    }
    throw new HarnessError("notFound", 404);
  };
}
