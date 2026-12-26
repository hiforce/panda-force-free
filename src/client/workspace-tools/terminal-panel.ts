import { requireVendorStyle } from "../core/vendor-style.js";
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { Translate } from "../../shared/i18n/messages.js";
import type { DomLookup } from "../contracts/platform.js";
import { getBrowserI18n, localizeText } from "../i18n/index.js";

const TERMINAL_RECONNECT_MS = 1000;

interface TerminalState {
  hostId: string;
  term: Terminal | null;
  fit: FitAddon | null;
  ws: WebSocket | null;
  outputGeneration: number;
  resizeObserver: ResizeObserver | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  loading: Promise<void> | null;
}

/**
 * Embedded terminal panel: xterm lifecycle, the /terminal WebSocket with
 * reconnect, and fit/resize propagation. The working directory and auth
 * re-check come from the app via callbacks.
 */
export function createTerminalPanel({
  $,
  getCwd,
  onAuthCheck,
  t = getBrowserI18n().t,
}: {
  $: DomLookup;
  getCwd(): string;
  onAuthCheck(): void;
  t?: Translate;
}) {
  const terminalStates: { side: TerminalState } = {
    side: {
      hostId: "sideTerminalHost",
      term: null,
      fit: null,
      ws: null,
      outputGeneration: 0,
      resizeObserver: null,
      reconnectTimer: null,
      loading: null,
    },
  };

  function terminalIsVisible(terminalState: TerminalState) {
    const host = $(`#${terminalState.hostId}`);
    return host?.isConnected && !host.closest("[hidden]");
  }
  function fitTerminal(terminalState: TerminalState) {
    const host = $(`#${terminalState.hostId}`);
    if (!terminalState.fit || !terminalIsVisible(terminalState) || host.clientWidth < 1 || host.clientHeight < 1)
      return;
    try {
      terminalState.fit.fit();
    } catch {}
  }
  function sendTerminalResize(terminalState: TerminalState) {
    const ws = terminalState.ws,
      term = terminalState.term;
    if (ws?.readyState === WebSocket.OPEN && term)
      ws.send(JSON.stringify({ type: "resize", cols: term.cols, rows: term.rows }));
  }
  let disposed = false;
  function connectTerminal(terminalState: TerminalState) {
    if (disposed || !terminalIsVisible(terminalState)) return;
    const ready = terminalState.ws?.readyState;
    if (ready === WebSocket.OPEN || ready === WebSocket.CONNECTING) return;
    clearTimeout(terminalState.reconnectTimer ?? undefined);
    terminalState.reconnectTimer = null;
    const proto = location.protocol === "https:" ? "wss:" : "ws:",
      host = $(`#${terminalState.hostId}`),
      ws = new WebSocket(`${proto}//${location.host}/terminal?cwd=${encodeURIComponent(getCwd())}`);
    terminalState.ws = ws;
    const generation = ++terminalState.outputGeneration;
    ws.binaryType = "arraybuffer";
    host.dataset.connected = "false";
    ws.onopen = () => {
      if (disposed || terminalState.ws !== ws) return;
      host.dataset.connected = "true";
      requestAnimationFrame(() => {
        if (disposed || terminalState.ws !== ws || !terminalIsVisible(terminalState)) return;
        fitTerminal(terminalState);
        sendTerminalResize(terminalState);
        terminalState.term?.focus();
      });
    };
    ws.onmessage = async (event) => {
      if (disposed || terminalState.ws !== ws) return;
      const data =
        event.data instanceof Blob
          ? new Uint8Array(await event.data.arrayBuffer())
          : event.data instanceof ArrayBuffer
            ? new Uint8Array(event.data)
            : String(event.data);
      if (!disposed && terminalState.outputGeneration === generation) terminalState.term?.write(data);
    };
    ws.onerror = () => ws.close();
    ws.onclose = () => {
      if (disposed || terminalState.ws !== ws) return;
      terminalState.ws = null;
      onAuthCheck();
      host.dataset.connected = "false";
      if (terminalIsVisible(terminalState))
        terminalState.reconnectTimer = setTimeout(() => {
          terminalState.reconnectTimer = null;
          connectTerminal(terminalState);
        }, TERMINAL_RECONNECT_MS);
    };
  }
  async function initializeTerminal(terminalState: TerminalState) {
    if (disposed) return;
    if (terminalState.term) {
      connectTerminal(terminalState);
      requestAnimationFrame(() => fitTerminal(terminalState));
      return;
    }
    if (terminalState.loading) return terminalState.loading;
    requireVendorStyle("/vendor/xterm/xterm.css");
    terminalState.loading = import("/terminal-runtime.bundle.js")
      .then(({ Terminal, FitAddon }) => {
        if (disposed || !terminalIsVisible(terminalState)) return;
        const dark = matchMedia("(prefers-color-scheme:dark)").matches,
          host = $(`#${terminalState.hostId}`),
          term = new Terminal({
            cursorBlink: true,
            cursorStyle: "block",
            fontFamily: 'ui-monospace, "SFMono-Regular", "SF Mono", Menlo, Consolas, monospace',
            fontSize: 13,
            lineHeight: 1.2,
            scrollback: 5000,
            theme: dark
              ? { background: "#181818", foreground: "#f2f2f2", cursor: "#f2f2f2", selectionBackground: "#3b4a5a" }
              : { background: "#ffffff", foreground: "#0d0d0d", cursor: "#0d0d0d", selectionBackground: "#c8dcf4" },
          }),
          fit = new FitAddon();
        term.loadAddon(fit);
        host.replaceChildren();
        term.open(host);
        terminalState.term = term;
        terminalState.fit = fit;
        term.onData((data) => {
          const ws = terminalState.ws;
          if (ws?.readyState === WebSocket.OPEN) ws.send(new TextEncoder().encode(data));
        });
        term.onResize(() => sendTerminalResize(terminalState));
        terminalState.resizeObserver = new ResizeObserver(() =>
          requestAnimationFrame(() => fitTerminal(terminalState)),
        );
        terminalState.resizeObserver.observe(host);
        connectTerminal(terminalState);
        if (globalThis.__pandaForceTest)
          (globalThis as typeof globalThis & { __codexTerminals?: typeof terminalStates }).__codexTerminals =
            terminalStates;
      })
      .catch(() => {
        if (disposed || !terminalIsVisible(terminalState)) return;
        localizeText($(`#${terminalState.hostId}`), "errors.couldNotLoadTerminalCloseAndReopenToRetry", undefined, t);
        onAuthCheck();
      })
      .finally(() => {
        terminalState.loading = null;
      });
    return terminalState.loading;
  }

  function dispose() {
    disposed = true;
    for (const state of Object.values(terminalStates)) {
      clearTimeout(state.reconnectTimer ?? undefined);
      state.reconnectTimer = null;
      state.resizeObserver?.disconnect();
      if (state.ws) {
        state.ws.onclose = null;
        state.ws.close();
        state.ws = null;
      }
      state.fit?.dispose();
      state.fit = null;
      state.term?.dispose();
      state.term = null;
    }
  }
  function openTerminal() {
    const state = terminalStates.side;
    if (disposed || !terminalIsVisible(state)) return;
    void initializeTerminal(state);
    fitTerminal(state);
    state.term?.focus();
  }

  return { dispose, openTerminal, fitTerminal: () => fitTerminal(terminalStates.side) };
}
