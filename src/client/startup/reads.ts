import { needsSessions } from "../core/route-demand.js";
import type { ProjectVisibility, WorkspaceConfiguration } from "../../shared/engine/types.js";
import type { RpcResults } from "../contracts/rpc.js";
import { readJsonResponse } from "../core/http-json.js";

interface StartupReadResults {
  config: WorkspaceConfiguration;
  visibility: ProjectVisibility;
  threads: RpcResults["thread/list"];
}

export type StartupReads = { [K in keyof StartupReadResults]?: Promise<StartupReadResults[K] | null> };

export function startStartupReads({ fetchImpl = globalThis.fetch, timeoutMs = 8000 } = {}) {
  if (globalThis.__pandaForceStartupReads) return;
  async function read<T>(path: string, options?: RequestInit): Promise<T | null> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(path, { cache: "no-store", ...options, signal: controller.signal });
      return response.ok ? await readJsonResponse<T>(response) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  const config = read<StartupReadResults["config"]>("/api/config");
  if (!needsSessions() || globalThis.__pandaForceIdentity?.role === "member") {
    globalThis.__pandaForceStartupReads = { config };
    return;
  }
  globalThis.__pandaForceStartupReads = {
    config,
    visibility: read<StartupReadResults["visibility"]>("/api/projects/visibility"),
    threads: read<{ type: string; result?: StartupReadResults["threads"] }>("/api/rpc", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: 0,
        method: "thread/list",
        params: { limit: 50, sortKey: "recency_at", sortDirection: "desc" },
      }),
    }).then((message) => (message?.type === "rpc/result" ? (message.result ?? null) : null)),
  };
}

export async function takeStartupRead<K extends keyof StartupReadResults, T>(
  name: K,
  fallback: () => T | Promise<T>,
): Promise<StartupReadResults[K] | Awaited<T>> {
  const reads = globalThis.__pandaForceStartupReads;
  const pending = reads?.[name];
  if (reads && pending) {
    delete reads[name];
    const value = await pending;
    if (value != null) return value;
  }
  return await fallback();
}
