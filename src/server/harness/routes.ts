import { HarnessError } from "../../shared/harness/contracts.js";
import {
  isRuntimeCreationOperationId,
  isRuntimeCreationScope,
  runtimeCreationPath,
} from "../../shared/harness/runtime-creation.js";
import type { HarnessSourcePage } from "./ports.js";
import { validId } from "./conversation-state.js";
import { parseJson, type Route, type RouteContext } from "../http/router.js";
import { readJsonBody, RequestBodyError } from "../http/body.js";
import { respondJson } from "../http/respond.js";
import type { HarnessRegistry, HarnessPrincipal } from "./registry.js";
import type { HarnessConversations } from "./conversations.js";
import type { HarnessDiagnostics } from "./diagnostics.js";
import { respondHarnessRouteError } from "../http/harness-route-error.js";
import { harnessConversationRequest, type HarnessMemoryAction } from "./conversation-routes.js";
import { runtimeSettingsInput } from "./registry-input.js";
import { runtimeCreationScope } from "./registry-settings.js";

export type { HarnessMemoryAction } from "./conversation-routes.js";

export function harnessRoutes(options: {
  registry: HarnessRegistry;
  conversations: HarnessConversations;
  diagnostics: HarnessDiagnostics;
  principal(context: RouteContext): HarnessPrincipal;
  memoryAction?: HarnessMemoryAction;
  defaultCwd: string;
  importSession(principal: HarnessPrincipal, id: string): Promise<HarnessSourcePage & { projectId?: string }>;
}): Route[] {
  const route = (
    path: Route["path"],
    methods: string[],
    work: (context: RouteContext, principal: HarnessPrincipal) => Promise<unknown>,
  ): Route => ({
    path,
    method: methods,
    onError: respondHarnessRouteError,
    async handler(context) {
      const value = await work(context, options.principal(context));
      respondJson(context.res, context.req.method === "POST" ? 201 : 200, value);
    },
  });
  const root = "/api/personal/harness/conversations";
  const conversation = harnessConversationRequest(root, options.conversations, options.memoryAction);
  return [
    route("/api/harness-runtimes/operations/preview", ["POST"], async (context, principal) => {
      if (!principal.administrator) throw new HarnessError("forbidden", 403);
      const body = await readJsonBody(context.req);
      if (typeof body.profileId !== "string") throw new HarnessError("invalidInput");
      return options.registry.preview(principal, body.profileId, options.defaultCwd);
    }),
    {
      path: runtimeCreationPath,
      method: "POST",
      onError: (context, error) =>
        respondHarnessRouteError(
          context,
          error instanceof RequestBodyError ? new HarnessError("invalidInput", error.status) : error,
        ),
      guards: [
        (context) => {
          if (!options.principal(context).administrator) throw new HarnessError("forbidden", 403);
        },
        parseJson(16_384),
      ],
      async handler(context) {
        const input = context.json!;
        if (!isRuntimeCreationOperationId(input.operationId) || !isRuntimeCreationScope(input.scope))
          throw new HarnessError("invalidInput");
        const principal = options.principal(context);
        if (input.scope !== runtimeCreationScope(principal.owner))
          throw new HarnessError("creationAccountChanged", 403);
        const receipt = await options.registry.create(principal, runtimeSettingsInput(input), input.operationId);
        respondJson(context.res, 201, receipt);
      },
    },
    route(
      (path) => /^\/api\/harness-runtimes(?:\/[^/]+(?:\/(?:probe|ping|enabled))?)?$/.test(path),
      ["GET", "POST", "PATCH", "DELETE"],
      async (context, principal) => {
        const segments = context.url.pathname.split("/").filter(Boolean),
          id = segments[2];
        if (context.req.method === "GET") {
          if (id) throw new HarnessError("notFound", 404);
          return options.registry.catalog(principal);
        }
        if (segments[3] === "probe") {
          if (context.req.method !== "POST") throw new HarnessError("invalidInput");
          return options.registry.probe(principal, id!, options.defaultCwd);
        }
        const input = await readJsonBody(context.req);
        if (segments[3] === "enabled") {
          if (
            context.req.method !== "PATCH" ||
            !id ||
            !Number.isSafeInteger(input.revision) ||
            typeof input.enabled !== "boolean"
          )
            throw new HarnessError("invalidInput");
          return options.registry.setEnabled(principal, id, Number(input.revision), input.enabled);
        }
        if (context.req.method === "DELETE") {
          if (!id || segments[3] || !Number.isSafeInteger(input.revision)) throw new HarnessError("invalidInput");
          return options.registry.remove(principal, id, Number(input.revision));
        }
        if (segments[3] === "ping") {
          if (context.req.method !== "POST" || typeof input.requestId !== "string")
            throw new HarnessError("invalidInput");
          return options.diagnostics.ping(principal, id!, input.requestId);
        }
        if ((id && context.req.method !== "PATCH") || (!id && context.req.method !== "POST"))
          throw new HarnessError("invalidInput");
        return options.registry.configure(principal, runtimeSettingsInput(input, id));
      },
    ),
    route("/api/personal/harness/import", ["POST"], async (context, principal) => {
      if (!principal.administrator) throw new HarnessError("forbidden", 403);
      const input = await readJsonBody(context.req);
      if (
        typeof input.threadId !== "string" ||
        typeof input.runtimeId !== "string" ||
        (input.confirmedId !== undefined && (typeof input.confirmedId !== "string" || !validId(input.confirmedId)))
      )
        throw new HarnessError("invalidInput");
      const imported = await options.importSession(principal, input.threadId);
      return options.conversations.importNative(
        principal,
        input.threadId,
        input.runtimeId,
        imported,
        input.confirmedId,
      );
    }),
    route((path) => path === root || path.startsWith(root + "/"), ["GET", "POST", "PATCH", "DELETE"], conversation),
  ];
}
