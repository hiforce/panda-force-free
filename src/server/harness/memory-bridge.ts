import { isRecord } from "../../shared/records.js";
import { reportFailure } from "../../shared/operation-diagnostics.js";
import { applicationMcp } from "./application-mcp.js";
import { memoryTool, callMemoryTool, type MemoryLookup } from "./memory-tool.js";
import type { ConversationMemoryTools } from "./ports.js";

// One endpoint per turn. Discovery is allowed at session creation, reads only during the leased prompt.
export class TurnMemoryBridge implements ConversationMemoryTools {
  private endpoint?: Awaited<ReturnType<typeof applicationMcp>>;
  private active?: { sessionId: string; runId: string; lookup: MemoryLookup };
  private readonly lifetime = new AbortController();
  constructor(private readonly stopped: () => boolean) {}
  activate(sessionId: string, runId: string, lookup: MemoryLookup) {
    this.active = { sessionId, runId, lookup };
  }
  private current() {
    return !this.lifetime.signal.aborted && !this.stopped() ? this.active : undefined;
  }
  private async invoke(args: unknown) {
    const active = this.current();
    if (!active) throw Error("Inactive recall");
    const text = await callMemoryTool(active.lookup, args);
    if (active !== this.current()) throw Error("Expired recall");
    return text;
  }
  async http() {
    try {
      this.endpoint ??= await applicationMcp(
        [memoryTool],
        {
          signal: this.lifetime.signal,
          started() {},
          call: async (input) => ({ success: true, text: await this.invoke(input.arguments) }),
        },
        () => {
          const current = this.current();
          return current ? { sessionId: current.sessionId, runId: current.runId } : null;
        },
        undefined,
        "read",
      );
      return this.endpoint.mcpServer;
    } catch (error) {
      reportFailure("harness.memory.transport", error);
      return undefined;
    }
  }
  async message(params: Record<string, unknown>) {
    if (this.lifetime.signal.aborted || this.stopped()) throw Error("Inactive recall");
    if (params.method === "server/discover")
      return { result: { supportedVersions: ["2026-07-28"], capabilities: { tools: {} } } };
    if (params.method === "tools/list") return { result: { tools: [memoryTool] } };
    if (params.method !== "tools/call" || !isRecord(params.params) || params.params.name !== memoryTool.name)
      return { error: { code: -32601, message: "Unknown memory tool" } };
    try {
      const text = await this.invoke(params.params.arguments);
      return { result: { resultType: "complete", content: [{ type: "text", text }] } };
    } catch {
      return {
        result: {
          resultType: "complete",
          isError: true,
          content: [{ type: "text", text: "Memory lookup unavailable" }],
        },
      };
    }
  }
  async close() {
    this.active = undefined;
    this.lifetime.abort();
    await this.endpoint?.close();
  }
}
