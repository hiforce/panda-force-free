import { botHomeHeading, botHomeLoading } from "../bots/home-shell.js";
import { botRequest } from "../bots/api.js";
import type { BotWorkspaceOverview } from "../../shared/bots/workspace.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { LazyRuntime, RuntimeLoadError } from "../core/lazy-runtime.js";
import { isModuleNetworkError } from "../core/module-network-error.js";
import { setMessageHtml } from "../i18n/index.js";
import { escapeHtml } from "../../shared/html.js";
import type { botPageFactories } from "../bots/runtime.js";
import type { settingsPageFactories } from "./runtime.js";
import type { SettingsPageMount } from "../contracts/settings-page.js";

const runtime = new LazyRuntime<typeof import("./runtime.js")>({
  prime: async () => {},
  isTransferFailure: isModuleNetworkError,
  evaluate: (entry) => (entry ? import("/settings-pages.bundle.js?retry=1") : import("/settings-pages.bundle.js")),
});
const botRuntime = new LazyRuntime<typeof import("../bots/runtime.js")>({
  prime: async () => {},
  isTransferFailure: isModuleNetworkError,
  maxTransferRetries: 2,
  evaluate: (entry) =>
    entry === 0
      ? import("/bots.bundle.js")
      : entry === 1
        ? import("/bots.bundle.js?retry=1")
        : import("/bots.bundle.js?retry=2"),
});

/** One cached view owns each page; leaving always clears its secrets and invalidates late module loads. */
export function createLazySettingsPage(
  t: Translate,
  kind: keyof typeof settingsPageFactories | keyof typeof botPageFactories,
) {
  const isBot = kind === "botWorkspace" || kind === "bots";
  const isHome = () => kind === "botWorkspace" && mountOptions?.route?.split("?")[0] === "/bots";
  let overviewController: AbortController | undefined;
  let epoch = 0,
    mountedHost: HTMLElement | null = null,
    mountedKey = "",
    mountOptions: SettingsPageMount | undefined,
    fatal = false,
    view: { show(host: HTMLElement, options?: SettingsPageMount): void; hide(): void } | null = null;
  function hide() {
    epoch++;
    overviewController?.abort();
    overviewController = undefined;
    mountedHost = null;
    mountedKey = "";
    view?.hide();
  }
  function failure(host: HTMLElement, retryable: boolean) {
    setMessageHtml(
      host,
      `<p role="status">${escapeHtml(t(isBot ? (retryable ? "cli.botLoadFailed" : "common.pageReloadRequired") : retryable ? "settings.pageLoadFailed" : "settings.pageReloadRequired"))}</p><button type="button" class="wb-button">${escapeHtml(t(retryable ? "common.retry" : "common.reloadWorkspace"))}</button>`,
    );
    host.querySelector("button")!.onclick = () => {
      mountedHost = null;
      return retryable ? show(host, mountOptions) : location.reload();
    };
  }
  function mount(host: HTMLElement, create?: (t: Translate) => NonNullable<typeof view>) {
    try {
      view ??= create!(t);
      view.show(host, mountOptions);
    } catch {
      fatal = true;
      failure(host, false);
    }
  }
  async function loadFactory(current: number) {
    if (kind !== "bots" && kind !== "botWorkspace") return (await runtime.load()).settingsPageFactories[kind];
    // Only the active assistant home needs the overview. Overlap its read with the cold module request.
    const overview = isHome()
      ? botRequest<BotWorkspaceOverview>(
          "/workspace",
          "GET",
          (overviewController = new AbortController()).signal,
        ).catch(() => undefined)
      : undefined;
    let module: Awaited<ReturnType<typeof botRuntime.load>>;
    try {
      module = await botRuntime.load();
    } catch (error) {
      // Only a failed transfer is safe to repeat. Keep the final URL for a manual retry.
      if (!(error instanceof RuntimeLoadError && error.phase === "transfer" && error.retryable)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (current !== epoch) return;
      module = await botRuntime.load();
    }
    return kind === "botWorkspace"
      ? (translate: Translate) => module.botPageFactories.botWorkspace(translate, overview)
      : module.botPageFactories.bots;
  }
  function show(host: HTMLElement, options?: SettingsPageMount) {
    const key = JSON.stringify(options ?? {});
    if (mountedHost === host && mountedKey === key) return;
    hide();
    mountedHost = host;
    mountedKey = key;
    mountOptions = options;
    if (fatal) return failure(host, false);
    const current = epoch;
    if (view) return mount(host);
    setMessageHtml(
      host,
      isHome()
        ? `<section class="bot-workspace" aria-busy="true">${botHomeHeading(t, true)}${botHomeLoading(t)}</section>`
        : `<p role="status">${escapeHtml(t(isBot ? "cli.botLoading" : "settings.pageLoading"))}</p>`,
    );
    void loadFactory(current).then(
      (create) => {
        if (current !== epoch || !create) return;
        mount(host, create);
      },
      (error) => {
        if (current !== epoch) return;
        overviewController?.abort();
        const retryable = error instanceof RuntimeLoadError && error.retryable;
        fatal = !retryable;
        failure(host, retryable);
      },
    );
  }
  return { show, hide };
}
