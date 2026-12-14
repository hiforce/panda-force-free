import type { HarnessContextPolicy } from "../../../shared/harness/context-budget.js";
import { HarnessError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import type { HarnessApplicationPolicy, HarnessOpenOptions } from "../ports.js";
import { acpRecord } from "./acp.js";
import { AcpSessionAgent, type AcpLaunchOptions } from "./acp-session.js";

const nativeModes = {
  ask: "default",
  "accept-edits": "auto-edit",
  plan: "plan",
  "full-access": "yolo",
} as const satisfies Partial<Record<HarnessPermissionMode, string>>;

const reviewedQwenVersion = (version: unknown) => version === "0.29.6" || version === "0.30.0";

// Reviewed built-in tool catalogue. Scoped creation uses only the
// application MCP server, not the ordinary conversation's native tools.
const nativeTools = [
  "exec",
  "edit",
  "write_file",
  "read_file",
  "zoom_image",
  "grep_search",
  "glob",
  "run_shell_command",
  "todo_write",
  "save_memory",
  "manage_memory",
  "search_memory",
  "agent",
  "skill",
  "exit_plan_mode",
  "enter_plan_mode",
  "web_fetch",
  "web_search",
  "image_gen",
  "list_directory",
  "lsp",
  "ask_user_question",
  "cron_create",
  "cron_list",
  "cron_delete",
  "autofix_pr",
  "loop_wakeup",
  "create_sub_session",
  "list_agents",
  "task_stop",
  "task_create",
  "task_update",
  "task_list",
  "team_create",
  "team_delete",
  "team_plan_approval",
  "request_shutdown",
  "send_message",
  "structured_output",
  "monitor",
  "notebook_edit",
  "tool_call",
  "tool_search",
  "read_mcp_resource",
  "advisor",
  "enter_worktree",
  "exit_worktree",
  "workflow",
  "artifact",
  "record_artifact",
  "record_source",
  "report_findings",
  "get_goal",
  "update_goal",
  "omni_downsample_image",
  "omni_downscale_video",
  "omni_downsample_audio",
  "omni_extract_keyframes",
  "omni_extract_audio",
  "omni_clip_video",
  "omni_convert_image",
  "omni_transcribe_audio",
  "omni_clip_image",
  "omni_clip_audio",
  "omni_caption_image",
  "omni_caption_audio",
  "omni_ocr_image",
  "omni_understand_video_segments",
  "omni_recall_media_memory",
  "propose_goal",
  "display_image",
] as const;

/** The native Qwen Code CLI advertises model, reasoning, image and resume support via ACP. */
export class QwenCodeHarnessAgent extends AcpSessionAgent {
  constructor(
    launch: AcpLaunchOptions,
    private readonly cleanup?: () => Promise<void>,
    restricted = false,
    private readonly application?: HarnessApplicationPolicy,
    contextPolicy?: HarnessContextPolicy,
  ) {
    if (application && (application.scope !== "creation" || !("command" in launch)))
      throw new HarnessError("capabilityUnavailable", 409);
    const scoped = restricted || !!application;
    super(launch, {
      args: [
        "--acp",
        "--safe-mode",
        "--approval-mode",
        "default",
        ...(application
          ? [
              "--allowed-mcp-server-names",
              application.mcpServer.name,
              "--exclude-tools",
              ...nativeTools,
              "--append-system-prompt",
              application.instructions,
            ]
          : []),
      ],
      effortId: "reasoning_effort",
      permissionMode: "ask",
      permissionModes: scoped ? ["ask", "plan"] : ["ask", "accept-edits", "plan", "full-access"],
      nativeModes: scoped ? { ask: "default", plan: "plan" } : nativeModes,
      visibleThoughts: true,
      // The reviewed Qwen version implements pull-based input, not concurrent session/prompt.
      queuedSteering: {
        supports: (agent) => agent.name === "qwen-code" && reviewedQwenVersion(agent.version),
        signalMethod: "craft/midTurnSendNow",
        drainMethod: "craft/drainMidTurnQueue",
        // Qwen's mid-turn parser accepts inline images, but silently drops resource_link blocks.
        accepts: (content) =>
          content.every(
            (block) =>
              (block.type === "text" && typeof block.text === "string") ||
              (block.type === "image" &&
                typeof block.mimeType === "string" &&
                block.mimeType.startsWith("image/") &&
                typeof block.data === "string"),
          ),
        // Ordinary ACP prompts have no daemon/background prompt identifier.
        matchesDrain: (sessionId, params) => params.sessionId === sessionId && params.promptId === undefined,
        reply: (content) => ({ items: content ? [{ content }] : [], hasQueuedPrompt: false }),
      },
      // Qwen Code reports each model response in the transcript extension, not in session/prompt.
      reportedUsageFromUpdate: (update) =>
        update.sessionUpdate === "agent_message_chunk" ? acpRecord(update._meta).usage : undefined,
      ...(contextPolicy ? { contextPolicy } : {}),
      ...(application
        ? {
            application,
            applicationTransport: "http" as const,
            applicationAgentSupported: (agent: Record<string, unknown>) => reviewedQwenVersion(agent.version),
            allowApplicationTool: (tool: Record<string, unknown>) =>
              tool.kind === "other" &&
              (application.toolNames ?? []).some(
                (name) => acpRecord(tool._meta).toolName === `mcp__${application.mcpServer.name}__${name}`,
              ),
          }
        : {}),
    });
  }

  override async create(cwd: string, options?: HarnessOpenOptions) {
    const session = await super.create(cwd, options);
    // The native HTTP MCP catalogue is enumerated asynchronously after session/new.
    await this.application?.waitForToolDiscovery?.();
    return session;
  }

  override async close() {
    try {
      await super.close();
    } finally {
      await this.cleanup?.();
    }
  }
}
