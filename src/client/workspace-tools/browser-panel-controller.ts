import type { MessageId } from "../../shared/i18n/messages.js";
import type { PanelsPort } from "../contracts/shell-ports.js";
import type { DomLookup } from "../contracts/platform.js";
import { browserSandboxFor, normalizeBrowserUrl } from "./browser-panel.js";
import { localizeText } from "../i18n/index.js";

const BROWSER_LOAD_TIMEOUT_MS = 10000;

/**
 * Embedded browser panel: URL normalization, iframe loading with sandbox and
 * timeout handling, and the back/forward history. Panel opening stays in the
 * app shell (it touches the side-panel layout).
 */
export function createBrowserController({ $ }: { $: DomLookup }) {
  const browserState: PanelsPort["browserState"] = { history: [], index: -1, loadTimer: null, loadRequest: 0 };

  function setBrowserStatus(text: MessageId, tone: "ready" | "loading" | "loaded" | "error" = "ready") {
    const status = $("#browserStatus");
    status.dataset.tone = tone;
    localizeText($("#browserStatusText"), text);
  }
  function updateBrowserControls() {
    const current = browserState.history[browserState.index] || "";
    $("#browserBack").disabled = browserState.index <= 0;
    $("#browserForward").disabled = browserState.index < 0 || browserState.index >= browserState.history.length - 1;
    $("#browserRefresh").disabled = !current;
    for (const link of [$("#browserOpenExternal"), $("#browserNoticeExternal")]) {
      link.hidden = !current;
      if (current) link.href = current;
    }
  }
  function endBrowserWait() {
    clearTimeout(browserState.loadTimer ?? undefined);
    browserState.loadTimer = null;
    $("#browserLoading").hidden = true;
    $("#browserFrameShell").setAttribute("aria-busy", "false");
  }
  function showBrowserNotice(title: MessageId, description: MessageId) {
    endBrowserWait();
    localizeText($("#browserNoticeTitle"), title);
    localizeText($("#browserNoticeDescription"), description);
    $("#browserNotice").hidden = false;
    setBrowserStatus(title, "error");
  }
  function finishBrowserLoad(requestId: number) {
    if (requestId !== browserState.loadRequest) return;
    endBrowserWait();
    $("#browserNotice").hidden = true;
    setBrowserStatus("common.browserLoaded", "loaded");
  }
  function navigateBrowser(value: unknown, { push = true }: { push?: boolean } = {}) {
    const result = normalizeBrowserUrl(value);
    if (result.url === null) {
      browserState.loadRequest++;
      showBrowserNotice("common.invalidBrowserAddress", result.messageId);
      $("#browserUrl").setAttribute("aria-invalid", "true");
      return false;
    }
    const url = result.url;
    $("#browserUrl").removeAttribute("aria-invalid");
    $("#browserUrl").value = url;
    if (push && browserState.history[browserState.index] !== url) {
      browserState.history = browserState.history.slice(0, browserState.index + 1);
      browserState.history.push(url);
      browserState.index = browserState.history.length - 1;
    }
    const requestId = ++browserState.loadRequest,
      frame = $("#browserFrame");
    clearTimeout(browserState.loadTimer ?? undefined);
    $("#browserEmpty").hidden = true;
    $("#browserNotice").hidden = true;
    $("#browserLoading").hidden = false;
    frame.hidden = false;
    frame.setAttribute("sandbox", browserSandboxFor(url, location.href));
    $("#browserFrameShell").setAttribute("aria-busy", "true");
    setBrowserStatus("common.loadingPage", "loading");
    updateBrowserControls();
    frame.onload = () => finishBrowserLoad(requestId);
    frame.onerror = () =>
      requestId === browserState.loadRequest &&
      showBrowserNotice("common.browserLoadFailed", "common.browserLoadFailedDetail");
    browserState.loadTimer = setTimeout(() => {
      if (requestId === browserState.loadRequest)
        showBrowserNotice("common.browserEmbeddingBlocked", "common.browserEmbeddingBlockedDetail");
    }, BROWSER_LOAD_TIMEOUT_MS);
    frame.src = url;
    return true;
  }
  function moveBrowserHistory(delta: number) {
    const next = browserState.index + delta;
    if (next < 0 || next >= browserState.history.length) return;
    browserState.index = next;
    navigateBrowser(browserState.history[next], { push: false });
    updateBrowserControls();
  }

  return { browserState, navigateBrowser, moveBrowserHistory, updateBrowserControls };
}
