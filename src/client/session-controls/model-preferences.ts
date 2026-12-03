import type { DataView } from "../../shared/data-view.js";
import type { SessionSettings } from "../../shared/engine/types.js";
import type { StateReader } from "../contracts/ownership.js";
import { storage, STORAGE_KEYS } from "../core/storage.js";
import { createSessionModelCache } from "./model-cache.js";

export type SessionSettingsMessage = DataView<SessionSettings & { threadSettings?: SessionSettings }>;

interface SessionModelPreferencesOptions {
  state: Pick<StateReader<"models">, "active" | "sessionSettings">;
  context(): string;
  writeSession(id: string, value: SessionSettings): void;
}

export function createSessionModelPreferences({ state, context, writeSession }: SessionModelPreferencesOptions) {
  const localCache = createSessionModelCache(storage);
  let draftChoiceRevision = 0;
  const preferenceKey = (key: string) => (context() === "codex" ? key : `${key}:${context()}`);
  const cacheKey = (id: string, scope = context()) => (scope === "codex" ? id : JSON.stringify([scope, id]));

  function readLocal() {
    const id = state.active?.id;
    return id ? localCache.read(cacheKey(id)) : null;
  }

  function readSession(id = state.active?.id) {
    const value = id ? state.sessionSettings.get(id) : undefined;
    return value && (value.runtimeContext || "codex") === context() ? value : undefined;
  }

  function rememberChoice(model: string, effort: string) {
    const id = state.active?.id;
    if (!id) {
      draftChoiceRevision++;
      return;
    }
    writeSession(id, { ...state.sessionSettings.get(id), model, effort, runtimeContext: context(), source: "user" });
    localCache.write(cacheKey(id), { model, effort });
  }

  function prepareReceipt(
    id: string,
    { model, effort }: Readonly<{ model: string; effort: string }>,
    destinationContext: () => string | null,
    supportedEfforts?: readonly string[],
  ) {
    const scope = destinationContext();
    if (!id || !scope || (!model && !effort)) return null;
    // State views retain record identity, so reselecting the same values also invalidates a prior receipt.
    const base = state.sessionSettings.get(id);
    const key = cacheKey(id, scope);
    const draft = localCache.read(key);
    if (
      (draft?.model !== undefined && draft.model !== model) ||
      (draft?.effort !== undefined &&
        draft.effort !== effort &&
        (!supportedEfforts || supportedEfforts.includes(draft.effort)))
    )
      return null;
    return () => {
      const currentDraft = localCache.read(key);
      if (
        destinationContext() !== scope ||
        state.sessionSettings.get(id) !== base ||
        currentDraft?.model !== draft?.model ||
        currentDraft?.effort !== draft?.effort
      )
        return;
      writeSession(id, { model, effort, runtimeContext: scope, source: "remote" });
      if (draft) localCache.clear(key);
    };
  }

  function captureReceipt(
    threadId: string | undefined,
    selection: Readonly<{ model: string; effort: string }>,
    destinationContext: (id: string) => string | null,
    supportedEfforts?: readonly string[],
  ) {
    const prepare = (id: string) => prepareReceipt(id, selection, () => destinationContext(id), supportedEfforts);
    if (threadId) {
      const scope = destinationContext(threadId);
      const receipt = prepare(threadId);
      return (destination: string) =>
        destination === threadId && scope === destinationContext(destination) ? receipt : null;
    }
    const revision = draftChoiceRevision;
    return (destination: string) =>
      revision === draftChoiceRevision && state.sessionSettings.get(destination)?.source !== "user"
        ? prepare(destination)
        : null;
  }

  function applyRemote(id: string, settings: SessionSettingsMessage) {
    if (!id || !settings || typeof settings !== "object") return undefined;
    const model = settings.model || settings.threadSettings?.model;
    const effort =
      settings.reasoningEffort ??
      settings.effort ??
      settings.threadSettings?.effort ??
      settings.threadSettings?.reasoningEffort;
    if (!model && !effort) return undefined;
    const previous = state.sessionSettings.get(id);
    const runtimeContext = settings.runtimeContext || settings.threadSettings?.runtimeContext || "codex";
    if (
      (previous?.runtimeContext || "codex") !== runtimeContext ||
      (model && previous?.model !== model) ||
      (effort && previous?.effort !== effort)
    ) {
      writeSession(id, {
        ...((previous?.runtimeContext || "codex") === runtimeContext ? previous : {}),
        runtimeContext,
        ...(model ? { model } : {}),
        ...(effort ? { effort } : {}),
        source: "session",
      });
    }
    return readSession(id);
  }

  return {
    readLocal,
    readSession,
    savedModel: () => storage.get(preferenceKey(STORAGE_KEYS.model)),
    savedEffort: (model: string) => storage.get(preferenceKey(STORAGE_KEYS.effortFor(model))),
    chooseModel(model: string, previousEffort: string) {
      storage.set(preferenceKey(STORAGE_KEYS.model), model);
      rememberChoice(model, previousEffort);
    },
    chooseEffort(model: string, effort: string) {
      storage.set(preferenceKey(STORAGE_KEYS.effortFor(model)), effort);
      rememberChoice(model, effort);
    },
    captureReceipt,
    applyRemote,
  };
}
