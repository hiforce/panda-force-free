import type { BotChannelMessage, BotIntegrationRunView } from "../../shared/bots/integrations.js";
import type { BotContext } from "./ui.js";

export const integrationTabs = [
  ["channel", "bots.privateChannel"],
  ["runs", "bots.runHistory"],
  ["deliveries", "bots.receipts"],
] as const;
export type IntegrationTab = (typeof integrationTabs)[number][0];

interface Receipt {
  id: string;
  kind: string;
  state: string;
  failure?: string;
  receipt?: { id: string };
}

export interface IntegrationResultsView {
  tab: IntegrationTab;
  loading: boolean;
  channelItems: BotChannelMessage[];
  runItems: BotIntegrationRunView[];
  receiptItems: Receipt[];
  next: string | null;
}

interface ResultsResponse {
  messages?: BotChannelMessage[];
  runs?: BotIntegrationRunView[];
  deliveries?: Receipt[];
  next: string | null;
}

function emptyResults(tab: IntegrationTab, loading = false): IntegrationResultsView {
  return { tab, loading, channelItems: [], runItems: [], receiptItems: [], next: null };
}

function retainResults<T extends { id: string }>(
  current: T[],
  incoming: T[] | undefined,
  append: boolean,
  expanded: boolean,
) {
  if (!incoming) return current;
  if (append) return Array.from(new Map([...current, ...incoming].map((item) => [item.id, item])).values());
  if (!expanded) return incoming;
  const ids = new Set(incoming.map((item) => item.id));
  return [...incoming, ...current.filter((item) => !ids.has(item.id))];
}

/** Each selected result view owns its read, accumulated pages and continuation cursor. */
export function createIntegrationResults(api: BotContext["api"], onChange: () => void) {
  let path = "";
  let scope = new AbortController();
  let expanded = false;
  let view = emptyResults("channel");
  let active: { controller: AbortController; before?: string; promise: Promise<void> } | undefined;
  let afterPage: ReturnType<typeof Promise.withResolvers<void>> | undefined;

  function select(base: string, tab: IntegrationTab) {
    const nextPath = base ? `${base}/${tab}` : "";
    if (path === nextPath && view.tab === tab) return;
    active?.controller.abort();
    active = undefined;
    afterPage?.resolve();
    afterPage = undefined;
    path = nextPath;
    scope.abort();
    scope = new AbortController();
    expanded = false;
    view = emptyResults(tab, Boolean(path));
  }

  function apply(value: ResultsResponse, append: boolean) {
    if (append) expanded = true;
    const now = Date.now();
    view = {
      tab: view.tab,
      loading: false,
      channelItems: retainResults(view.channelItems, value.messages, append, expanded).filter(
        (item) => item.expiresAt > now,
      ),
      runItems: retainResults(view.runItems, value.runs, append, expanded),
      receiptItems: retainResults(view.receiptItems, value.deliveries, append, expanded),
      next: append || !expanded ? value.next : view.next,
    };
    onChange();
  }

  function load(before?: string) {
    if (!path) return Promise.resolve();
    // Keep an in-progress page, then refresh the head once for all waiting callers.
    if (active && !before && active.before) return (afterPage ??= Promise.withResolvers<void>()).promise;
    if (active && active.before === before) return active.promise;
    active?.controller.abort();
    const controller = new AbortController();
    const { signal } = controller;
    const url = path + (before ? "?before=" + encodeURIComponent(before) : "");
    const promise = api<ResultsResponse>(url, "GET", undefined, signal)
      .then((value) => {
        if (active?.controller === controller) apply(value, Boolean(before));
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (view.loading && active?.controller === controller) {
          view = { ...view, loading: false };
          onChange();
        }
        throw error;
      })
      .finally(() => {
        if (active?.controller !== controller) return;
        active = undefined;
        const refresh = afterPage;
        afterPage = undefined;
        if (refresh) void load().then(refresh.resolve, refresh.reject);
      });
    active = { controller, before, promise };
    return promise;
  }

  return {
    select,
    load,
    view: () => view,
    signal: () => scope.signal,
  };
}
