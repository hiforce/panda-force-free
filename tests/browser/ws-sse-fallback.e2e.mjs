import { createBrowserFixture } from "../support/browser-runtime.mjs";

import { artifact, launchOptions } from "../support/browser-runtime.mjs";
const runtime = await createBrowserFixture();

function installFailingBridge(page, mode) {
  return page.addInitScript((failureMode) => {
    const NativeWebSocket = globalThis.WebSocket;
    function FailingBridgeWebSocket(url, protocols) {
      if (new URL(String(url), location.href).pathname !== "/ws") {
        return protocols === undefined ? new NativeWebSocket(url) : new NativeWebSocket(url, protocols);
      }
      class SocketResource {
        readyState = NativeWebSocket.CONNECTING;
        close() {
          this.readyState = NativeWebSocket.CLOSED;
        }
        send() {
          throw new Error("The forced WebSocket failure must use SSE instead");
        }
        onopen = null;
        onmessage = null;
        onerror = null;
        onclose = null;
      }
      const socket = new SocketResource();
      queueMicrotask(() => {
        if (failureMode === "first-event-timeout") {
          socket.readyState = NativeWebSocket.OPEN;
          socket.onopen?.(new Event("open"));
          return;
        }
        socket.readyState = NativeWebSocket.CLOSED;
        socket.onerror?.(new Event("error"));
        socket.onclose?.(new CloseEvent("close", { code: 1006 }));
      });
      return socket;
    }
    for (const key of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) FailingBridgeWebSocket[key] = NativeWebSocket[key];
    globalThis.WebSocket = FailingBridgeWebSocket;
  }, mode);
}

const browser = await runtime.launchBrowser(launchOptions());
const base = runtime.base;
const results = [];
try {
  for (const mode of ["error-close", "first-event-timeout"]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !message.text().includes("404")) errors.push(message.text());
    });
    await installFailingBridge(page, mode);
    await page.goto(`${base}/new?ws-failure=${mode}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(
      () => {
        const state = globalThis.__pandaForceDebug?.state;
        return state?.transport === "sse" && state.connected && state.models.length > 0;
      },
      null,
      { timeout: 20_000 },
    );
    await page.locator("#workspacePreparation").waitFor({ state: "hidden", timeout: 10_000 });
    const composer = page.locator("#prompt:visible");
    await composer.waitFor({ timeout: 10_000 });
    const result = await page.evaluate(() => ({
      transport: globalThis.__pandaForceDebug.state.transport,
      connected: globalThis.__pandaForceDebug.state.connected,
      models: globalThis.__pandaForceDebug.state.models.length,
    }));
    await page.screenshot({ path: artifact(`ws-sse-fallback-${mode}.png`) });
    results.push({ mode, result, composerReady: await composer.isEnabled(), errors });
    await page.close();
  }
  console.log(JSON.stringify({ results }, null, 2));
  if (
    results.some(
      ({ result, composerReady, errors }) =>
        result.transport !== "sse" || !result.connected || !result.models || !composerReady || errors.length,
    )
  )
    process.exitCode = 1;
} finally {
  await browser.close();
}
