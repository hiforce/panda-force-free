import { HarnessError } from "../../../shared/harness/contracts.js";
import { respondJson } from "../../http/respond.js";
import type { MemoryProjectRequest, MemoryProjectRoutesOptions } from "./route-contracts.js";

export function terrainRoutes(options: Pick<MemoryProjectRoutesOptions, "memory">) {
  return {
    async source({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> {
      if (action === "memory-source" && !id && context.req.method === "GET") {
        const conversation = context.url.searchParams.get("conversation") ?? "";
        const message = context.url.searchParams.get("message") ?? "";
        if (![conversation, message].every((value) => /^[a-zA-Z0-9:_-]{1,128}$/u.test(value)))
          throw new HarnessError("invalidInput");
        const view = context.url.searchParams.get("view");
        if (view !== null && view !== "location") throw new HarnessError("invalidInput");
        respondJson(
          context.res,
          200,
          await (view === "location"
            ? options.memory.sourceHistory.sourceLocation(principal.owner, projectId, conversation, message)
            : options.memory.sourceHistory.sourceMessage(principal.owner, projectId, conversation, message)),
        );
        return;
      }
      throw new HarnessError("notFound", 404);
    },
    async terrain({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> {
      if (action === "memory-terrain" && !id && context.req.method === "GET") {
        const topic = context.url.searchParams.get("topic") ?? undefined;
        const plate = context.url.searchParams.get("plate") ?? undefined;
        const place = context.url.searchParams.get("place") ?? undefined;
        const view = context.url.searchParams.get("view");
        const hops = context.url.searchParams.get("hops");
        const at = context.url.searchParams.get("at");
        if (
          (view !== null && view !== "overview" && view !== "timeline" && view !== "focus" && view !== "atlas") ||
          (hops !== null && (view !== "focus" || (hops !== "1" && hops !== "2"))) ||
          (at !== null && (!/^\d{1,13}$/u.test(at) || Number(at) > Date.now())) ||
          [topic, plate, place].some((value) => value !== undefined && !/^[a-f0-9]{64}$/u.test(value))
        )
          throw new HarnessError("invalidInput");
        respondJson(
          context.res,
          200,
          await options.memory.terrain(principal.owner, projectId, topic, plate, {
            overview: view === "overview",
            atlas: view === "atlas",
            timeline: view === "timeline",
            focus: view === "focus" ? (hops === "1" ? 1 : 2) : undefined,
            place,
            ...(at !== null ? { at: Number(at) } : {}),
          }),
        );
        return;
      }
      throw new HarnessError("notFound", 404);
    },
    async catalog({ context, principal, projectId, action, id }: MemoryProjectRequest): Promise<void> {
      if (action !== "memory" || context.req.method !== "GET") throw new HarnessError("notFound", 404);
      if (id) {
        const rawBefore = context.url.searchParams.get("before");
        const before = rawBefore === null ? undefined : Number(rawBefore);
        if (rawBefore !== null && (!/^\d+$/u.test(rawBefore) || !Number.isSafeInteger(before) || before! < 1))
          throw new HarnessError("invalidInput");
        const detail = await options.memory.sourceHistory.detail(principal.owner, projectId, id, before);
        respondJson(context.res, 200, { ...detail.current, ...detail });
        return;
      }
      const raw = context.url.searchParams.get("offset") ?? "0";
      const offset = Number(raw);
      if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(offset)) throw new HarnessError("invalidInput");
      const query = (context.url.searchParams.get("q") ?? "").trim().toLowerCase().slice(0, 160);
      if (context.url.searchParams.get("view") === "topics") {
        const topic = context.url.searchParams.get("topic") ?? "";
        if (topic && !/^[a-f0-9]{64}$/u.test(topic)) throw new HarnessError("invalidInput");

        respondJson(
          context.res,
          200,
          await options.memory.indexes.topics.page(principal.owner, projectId, topic, query, offset),
        );
        return;
      }
      const [matches, index, materials] = await Promise.all([
        options.memory.find(principal.owner, projectId, query),
        options.memory.indexes.status(principal.owner, projectId),
        offset === 0 ? options.memory.retrieval.findMaterials(principal.owner, projectId, query) : undefined,
      ]);
      const page = matches.slice(offset, offset + 40);
      respondJson(context.res, 200, {
        entries: page,
        index,
        materials,
        next: offset + page.length < matches.length ? offset + 40 : null,
      });
    },
  };
}
