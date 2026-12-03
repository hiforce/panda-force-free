import { request } from "../core/http-client.js";
import { requestJson, requireOkResponse } from "../core/http-json.js";
import { PluginApiError } from "../core/http-errors.js";
import type { SiteSampleSource, SiteSampleBuild } from "../../shared/plugins/site-samples.js";

function json<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  return requestJson("/api/site-samples" + path, {
    method,
    body,
    error: (status, payload) => new PluginApiError(status, payload),
  });
}
export const siteSampleApi = {
  list: () => json<{ builds: SiteSampleBuild[] }>(""),
  lookup: (source: SiteSampleSource) => json<{ build: SiteSampleBuild | null }>("/lookup", "POST", { source }),
  start: (id: string, source: SiteSampleSource) => json<{ build: SiteSampleBuild }>("", "POST", { id, source }),
  detail: (id: string) => json<{ build: SiteSampleBuild; logs: string }>("/detail?" + new URLSearchParams({ id })),
  cancel: (id: string) => json<{ build: SiteSampleBuild }>("/cancel", "POST", { id }),
  pages: (id: string) => json<{ pages: string[] }>("/pages?" + new URLSearchParams({ id })),
  async download(id: string) {
    const response = await request("/api/site-samples/download?" + new URLSearchParams({ id }));
    await requireOkResponse(response, (status, payload) => new PluginApiError(status, payload));
    return response.blob();
  },
  async preview(id: string, path: string) {
    const response = await request(
      `/api/site-samples/preview/${encodeURIComponent(id)}/${path.split("/").map(encodeURIComponent).join("/")}`,
    );
    await requireOkResponse(response, (status, payload) => new PluginApiError(status, payload));
    return response.text();
  },
};
