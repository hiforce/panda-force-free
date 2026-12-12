import type { ConnectorSettings } from "../../shared/connectors/contracts.js";
import type { SystemConnectorAdapter } from "./ports.js";
import { ConnectorError } from "./errors.js";

function baseUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2048 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value))
    throw new ConnectorError("invalidInput");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ConnectorError("invalidInput");
  }
  if (
    !["https:", "http:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    value.includes("\\") ||
    /(?:^|\/)\.{1,2}(?:\/|$)/.test(value)
  )
    throw new ConnectorError("invalidInput");
  return url.href.replace(/\/$/, "");
}
export function modelConnectorAdapter(
  env: NodeJS.ProcessEnv = process.env,
  send: typeof fetch = fetch,
): SystemConnectorAdapter {
  const configured: unknown = JSON.parse(env.PANDA_FORCE_MODEL_CONNECTOR_URLS || '["https://api.openai.com/v1"]');
  if (!Array.isArray(configured) || configured.length > 128) throw new Error("Invalid approved model endpoints");
  const approved = new Set(configured.map(baseUrl));
  function normalizeSettings(values: ConnectorSettings): ConnectorSettings {
    const url = baseUrl(values.baseUrl);
    if (!approved.has(url)) throw new ConnectorError("forbidden");
    if (
      !["responses", "chat-completions"].includes(values.protocol) ||
      typeof values.model !== "string" ||
      !values.model ||
      values.model.length > 256 ||
      /[\p{Cc}\p{Cf}\p{Cs}]/u.test(values.model)
    )
      throw new ConnectorError("invalidInput");
    return { baseUrl: url, protocol: values.protocol, model: values.model };
  }
  return {
    capabilities: ["model-api"],
    normalizeSettings,
    normalizeCredentials(_settings, values) {
      if (!values.apiKey || !/^[\x21-\x7e]+$/.test(values.apiKey)) throw new ConnectorError("invalidInput");
      return { apiKey: values.apiKey };
    },
    credentialScope: (settings) => settings.baseUrl,
    async test(settings, credentials, signal) {
      signal.throwIfAborted();
      const config = normalizeSettings(settings);
      const response = await send(config.baseUrl + "/models", {
        method: "GET",
        headers: { Authorization: "Bearer " + credentials.apiKey },
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw new ConnectorError("verificationFailed");
      }
      // Verify that the configured model exists without dispatching a billable prompt.
      const limit = 1024 * 1024;
      const reader = response.body?.getReader();
      if (!reader) throw new ConnectorError("verificationFailed");
      let size = 0;
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > limit) throw new ConnectorError("verificationFailed");
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      signal.throwIfAborted();
      let body: unknown;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw new ConnectorError("verificationFailed");
      }
      if (
        !body ||
        typeof body !== "object" ||
        !("data" in body) ||
        !Array.isArray(body.data) ||
        !body.data.some((model) => model && typeof model === "object" && model.id === config.model)
      )
        throw new ConnectorError("verificationFailed");
    },
  };
}
