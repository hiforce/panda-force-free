import type { HarnessCatalog, HarnessRuntimeView } from "../../shared/harness/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";

export type HarnessCatalogScope = "conversation" | "creation";
interface CatalogSource {
  list(): Promise<HarnessCatalog>;
  discover(id: string): Promise<HarnessRuntimeView>;
}

function catalogState(value: HarnessCatalog | null = null) {
  return {
    value,
    listing: undefined as Promise<void> | undefined,
    discoveries: new Map<string, Promise<HarnessRuntimeView>>(),
    freshUntil: new Map<string, number>(),
  };
}

/** A replaced catalog cannot accept responses from the previous runtime configuration. */
export class HarnessRuntimeCatalogs {
  private readonly states = { conversation: catalogState(), creation: catalogState() };
  private active = true;

  constructor(
    private readonly sources: Record<HarnessCatalogScope, CatalogSource>,
    private readonly t: Translate,
    private readonly listed: (scope: HarnessCatalogScope, catalog: HarnessCatalog) => void,
    private readonly discovered: (scope: HarnessCatalogScope, runtime: HarnessRuntimeView) => void,
  ) {}

  read(scope: HarnessCatalogScope) {
    return this.states[scope].value;
  }

  invalidate(scope: HarnessCatalogScope, retainList = false) {
    this.states[scope] = catalogState(retainList ? this.read(scope) : null);
  }

  discovering() {
    return Boolean(this.states.conversation.discoveries.size || this.states.creation.discoveries.size);
  }

  load(scope: HarnessCatalogScope) {
    const state = this.states[scope];
    if (!this.active) return Promise.resolve();
    state.listing ??= this.sources[scope]
      .list()
      .then((catalog) => {
        if (this.active && this.states[scope] === state) {
          state.value = catalog;
          this.listed(scope, catalog);
        }
      })
      .finally(() => {
        state.listing = undefined;
      });
    return state.listing;
  }

  async discover(scope: HarnessCatalogScope, id: string) {
    const state = this.states[scope],
      target = state.value?.runtimes.find((entry) => entry.id === id && entry.enabled);
    if (!this.active || !target) throw Error(this.t("harness.errorNotFound"));
    const key = JSON.stringify([id, target.revision]),
      previous = state.discoveries.get(key);
    if (target.status === "ready" && target.models.length && (state.freshUntil.get(key) ?? 0) > Date.now())
      return target;
    if (previous) return previous;
    const work = this.sources[scope]
      .discover(id)
      .then((runtime) => {
        const catalog = state.value,
          current = catalog?.runtimes.find((entry) => entry.id === id && entry.enabled);
        if (
          !this.active ||
          this.states[scope] !== state ||
          !catalog ||
          current?.revision !== target.revision ||
          runtime.id !== id ||
          runtime.revision !== target.revision
        )
          throw Error(this.t("harness.errorConflict"));
        catalog.runtimes = catalog.runtimes.map((entry) => (entry.id === id ? runtime : entry));
        state.freshUntil.set(key, Date.now() + 300000);
        if (state.freshUntil.size > 64) state.freshUntil.delete(state.freshUntil.keys().next().value!);
        this.discovered(scope, runtime);
        return runtime;
      })
      .finally(() => {
        state.discoveries.delete(key);
      });
    state.discoveries.set(key, work);
    return work;
  }

  dispose() {
    this.active = false;
  }
}
