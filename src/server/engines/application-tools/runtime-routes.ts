import type { HarnessRuntimeView } from "../../../shared/harness/contracts.js";
import type { HarnessCreationCapabilities } from "../../../shared/creation/media-executors.js";
import type { ApplicationRuntimePort } from "./runtime-port.js";
import type { Route, RouteContext } from "../../http/router.js";
import { respondJson } from "../../http/respond.js";
import { respondHarnessRouteError } from "../../http/harness-route-error.js";
import { HarnessError } from "../../../shared/harness/contracts.js";

/** Read-only discovery does not send a prompt or alter active session preferences. */
export function applicationRuntimeRoutes(
  port: ApplicationRuntimePort,
  owner: (context: RouteContext) => string,
  capabilities?: (owner: string, runtime: HarnessRuntimeView) => Promise<HarnessCreationCapabilities>,
): Route[] {
  const resolveCapabilities =
    capabilities ??
    ((_owner: string, runtime: HarnessRuntimeView) => {
      if (!port.creationCapabilities) throw new HarnessError("capabilityUnavailable", 409);
      return port.creationCapabilities(runtime);
    });
  const previews = capabilitySnapshots(resolveCapabilities);
  return [
    {
      path: "/api/model-catalog",
      method: ["GET"],
      onError: respondHarnessRouteError,
      async handler(context) {
        const id = context.url.searchParams.get("runtimeId"),
          scope = context.url.searchParams.get("scope"),
          catalogScope =
            scope === "bots" || scope === "creation" || scope === "project-memory" ? scope : scope === "conversation";
        if (id !== null && !/^[a-zA-Z0-9-]{1,64}$/.test(id)) throw new HarnessError("invalidInput");
        const actor = owner(context);
        const forCreation = async (runtime: HarnessRuntimeView) =>
          catalogScope === "creation"
            ? {
                ...runtime,
                creationCapabilities: await previews(actor, runtime, !!id),
              }
            : runtime;
        if (id) {
          respondJson(context.res, 200, { runtime: await forCreation(await port.discover(actor, id, catalogScope)) });
        } else {
          const catalog = await port.catalog(actor, catalogScope);
          respondJson(context.res, 200, {
            ...catalog,
            runtimes: await Promise.all(catalog.runtimes.map(forCreation)),
          });
        }
      },
    },
  ];
}

function capabilitySnapshots(
  resolve: (actor: string, runtime: HarnessRuntimeView) => Promise<HarnessCreationCapabilities>,
) {
  const cache = new Map<
    string,
    { until: number; value?: HarnessCreationCapabilities; reading?: Promise<HarnessCreationCapabilities> }
  >();
  return async (actor: string, runtime: HarnessRuntimeView, fresh: boolean) => {
    const key = JSON.stringify([actor, runtime]);
    let item = cache.get(key);
    if (!item) {
      if (cache.size >= 128) cache.delete(cache.keys().next().value!);
      item = { until: 0 };
      cache.set(key, item);
    }
    const entry = item;
    if (!entry.reading && (fresh || entry.until <= Date.now())) {
      entry.reading = resolve(actor, runtime)
        .then((value) => {
          entry.value = value;
          entry.until = Date.now() + 15000;
          return value;
        })
        .finally(() => {
          entry.reading = undefined;
        });
      if (!fresh && entry.value)
        void entry.reading.catch(() => {
          entry.until = Date.now() + 3000;
        });
    }
    return fresh || !entry.value ? entry.reading! : entry.value;
  };
}
