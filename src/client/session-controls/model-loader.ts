import { filterAppModels } from "../runtime-models/catalog.js";
import { createBridgeError } from "../../shared/bridge-errors.js";
import { isRecord } from "../../shared/records.js";

interface ModelCatalogLoaderOptions {
  request(signal: AbortSignal): Promise<unknown>;
  setStatus(status: "loading" | "error"): void;
  changed(): void;
  accept(models: ReturnType<typeof filterAppModels>): void;
  failed(error: unknown): void;
  context?(): string;
  contextChanged?(): void;
}

/** One catalog request owns its retries; concurrent views join the same promise. */
export function createModelCatalogLoader({
  request,
  setStatus,
  changed,
  accept,
  failed,
  context = () => "",
  contextChanged = () => {},
}: ModelCatalogLoaderOptions) {
  let pending: Promise<boolean> | null = null,
    pendingContext = "",
    generation = 0,
    expires = 0,
    activeController: AbortController | null = null;
  return function loadModels({ timeoutMs = 8000, attempts = 3, retryDelayMs = 500, force = false } = {}) {
    const scope = context();
    if (pending && pendingContext === scope) return pending;
    if (!force && scope === pendingContext && Date.now() < expires) return Promise.resolve(true);
    expires = 0;
    if (scope !== pendingContext) contextChanged();
    activeController?.abort();
    const current = ++generation;
    pendingContext = scope;
    setStatus("loading");
    changed();
    pending = (async () => {
      let lastError;
      for (let attempt = 0; attempt < attempts; attempt++) {
        if (current !== generation || context() !== scope) return false;
        const controller = new AbortController(),
          timer = setTimeout(() => controller.abort(), timeoutMs);
        activeController = controller;
        try {
          const response = await request(controller.signal);
          if (current !== generation || context() !== scope) return false;
          const message = isRecord(response) ? response : {};
          if (message.type !== "rpc/result")
            throw createBridgeError(
              message.error || "Could not load models",
              typeof message.code === "string" ? message.code : "",
            );
          const models = filterAppModels(isRecord(message.result) ? message.result.data : []);
          if (!models.length) throw new Error("No models available");
          accept(models);
          expires = Date.now() + 5000;
          return true;
        } catch (error) {
          if (current !== generation || context() !== scope) return false;
          lastError = controller.signal.aborted
            ? Object.assign(new Error("Model catalog request timed out", { cause: error }), {
                code: "model_catalog_timeout",
              })
            : error;
          if (attempt + 1 < attempts) await new Promise((resolve) => setTimeout(resolve, retryDelayMs * (attempt + 1)));
        } finally {
          clearTimeout(timer);
        }
      }
      setStatus("error");
      changed();
      failed(lastError);
      return false;
    })().finally(() => {
      if (current === generation) {
        pending = null;
        activeController = null;
      }
    });
    return pending;
  };
}
