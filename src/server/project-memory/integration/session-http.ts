import { HarnessError } from "../../../shared/harness/contracts.js";
import type { ConversationPrincipal } from "../../conversation-history/memory.js";
import type { RouteContext } from "../../http/router.js";
import type { memorySessionOperations } from "../session-operations.js";

export function memorySessionHttp(memory: ReturnType<typeof memorySessionOperations>) {
  return async (
    context: RouteContext,
    principal: ConversationPrincipal,
    id: string,
    action: string,
    input: Record<string, unknown>,
  ): Promise<unknown> => {
    if (action === "memory-summary" && context.req.method === "GET") {
      context.res.setHeader("Cache-Control", "private, no-store");
      return memory.summary(principal, id);
    }
    if (action === "memory" || action === "memory-policy") {
      context.res.setHeader("Cache-Control", "private, no-store");
      if (context.req.method === "GET")
        return action === "memory" ? memory.details(principal, id) : memory.settings(principal, id);
      if (context.req.method === "PATCH" && action === "memory-policy") {
        if (
          !Number.isSafeInteger(input.revision) ||
          !(input.write === undefined || input.write === null || typeof input.write === "boolean") ||
          !(input.recall === undefined || input.recall === null || typeof input.recall === "boolean") ||
          (input.paused !== undefined && typeof input.paused !== "boolean") ||
          (input.paused === undefined &&
            input.revoke !== true &&
            input.write === undefined &&
            input.recall === undefined) ||
          (input.revoke !== undefined && typeof input.revoke !== "boolean") ||
          (input.impactToken !== undefined &&
            (typeof input.impactToken !== "string" || !/^[a-f0-9]{64}$/u.test(input.impactToken)))
        )
          throw new HarnessError("invalidInput");
        return memory.configure(principal, id, {
          backfillDays: initialDays(input),
          revision: Number(input.revision),
          write: input.write,
          recall: input.recall,
          paused: input.paused,
          revoke: input.revoke === true,
          impactToken: typeof input.impactToken === "string" ? input.impactToken : undefined,
        });
      }
      throw new HarnessError("notFound", 404);
    }
    if (action === "memory-removal-impact" && context.req.method === "GET") {
      context.res.setHeader("Cache-Control", "private, no-store");
      return memory.removalImpact(principal, id);
    }
    if (action === "memory-refresh" && context.req.method === "POST") {
      context.res.setHeader("Cache-Control", "private, no-store");
      return memory.retry(principal, id);
    }
    if (action === "memory-backfill") {
      context.res.setHeader("Cache-Control", "private, no-store");
      if (context.req.method === "GET") return memory.backfill(principal, id);
      if (context.req.method === "POST")
        return memory.backfill(principal, id, {
          from: input.from,
          to: input.to,
          requestId: input.requestId,
          projectionOnly: input.projectionOnly,
          graphOnly: input.graphOnly,
        });
      throw new HarnessError("notFound", 404);
    }
  };
}

function initialDays(input: Record<string, unknown>) {
  const days = input.backfillDays;
  if (
    days !== undefined &&
    ((days !== 7 && days !== 30) || input.write !== true || input.revoke || input.paused !== undefined)
  )
    throw new HarnessError("invalidInput");
  return days;
}
