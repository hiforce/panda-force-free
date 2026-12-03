import type { MessageId } from "../../shared/i18n/messages.js";

const HTTP_PROTOCOLS = new Set(["http:", "https:"]);
const BASE_BROWSER_SANDBOX =
  "allow-downloads allow-forms allow-modals allow-popups allow-popups-to-escape-sandbox allow-presentation allow-scripts";

type BrowserAddress = { url: string; error: "" } | { url: null; error: string; messageId: MessageId };

export function normalizeBrowserUrl(value: unknown): BrowserAddress {
  const raw = String(value ?? "").trim();
  if (!raw) return { url: null, error: "Enter a URL", messageId: "common.enterUrl" };

  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(raw) && !/^[\w.-]+:\d+(?:[/?#]|$)/i.test(raw);
  const isLocal = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(raw);
  const candidate = hasScheme ? raw : `${isLocal ? "http" : "https"}://${raw}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return { url: null, error: "Enter a valid URL", messageId: "common.enterValidUrl" };
  }

  if (!HTTP_PROTOCOLS.has(parsed.protocol)) {
    return { url: null, error: "Only http:// and https:// URLs can be embedded", messageId: "common.httpUrlsOnly" };
  }
  if (parsed.username || parsed.password) {
    return {
      url: null,
      error: "URLs with embedded credentials are not supported",
      messageId: "common.noUrlCredentials",
    };
  }
  return { url: parsed.href, error: "" };
}

export function browserSandboxFor(targetUrl: string | URL, appUrl: string | URL) {
  try {
    const target = new URL(targetUrl);
    const app = new URL(appUrl);
    return target.origin === app.origin ? BASE_BROWSER_SANDBOX : `${BASE_BROWSER_SANDBOX} allow-same-origin`;
  } catch {
    return BASE_BROWSER_SANDBOX;
  }
}
