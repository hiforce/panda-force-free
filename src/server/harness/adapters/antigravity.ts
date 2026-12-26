import { HarnessError, type HarnessPermissionMode } from "../../../shared/harness/contracts.js";
import { AcpSessionAgent, type AcpLaunchOptions } from "./acp-session.js";
import type { HarnessApplicationPolicy } from "../ports.js";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { allowsNativeOutputWrite } from "../../engines/native-output-files.js";
import { acpRecord } from "./acp.js";

export class AntigravityHarnessAgent extends AcpSessionAgent {
  constructor(
    launch: AcpLaunchOptions,
    permissionMode: HarnessPermissionMode = "ask",
    scoped?: { name: string; application: HarnessApplicationPolicy },
  ) {
    if (permissionMode !== "ask" && permissionMode !== "always-approve" && permissionMode !== "full-access")
      throw new HarnessError("capabilityUnavailable", 409);
    // Preserve existing local auto-approve sessions. Host sockets must never change their launch flags.
    if ((scoped && permissionMode !== "ask") || ("socketPath" in launch && permissionMode === "always-approve"))
      throw new HarnessError("capabilityUnavailable", 409);
    super(launch, {
      args: scoped
        ? ["acp", "--sandbox", "--process-per-session", "--disable-telemetry", "--agent", scoped.name]
        : permissionMode === "always-approve"
          ? ["acp", "--dangerously-skip-permissions"]
          : ["acp"],
      effortId: "thought_level",
      permissionMode,
      permissionModes: scoped
        ? ["ask"]
        : permissionMode === "always-approve"
          ? ["ask", "always-approve", "full-access"]
          : ["ask", "full-access"],
      supportsConcurrentPromptSteering: (agent) => {
        if (agent.name !== "Antigravity ACP Server" || typeof agent.version !== "string") return false;
        const version = /^(\d+)\.(\d+)\.\d+$/.exec(agent.version);
        // Antigravity 1.5 added active-turn input through concurrent ACP prompts.
        return !!version && (Number(version[1]) > 1 || (version[1] === "1" && Number(version[2]) >= 5));
      },
      ...(scoped
        ? {
            application: scoped.application,
            applicationTransport: "http",
            allowApplicationTool: async (tool: Record<string, unknown>) => {
              if (scoped.application.nativeOutput && tool.kind === "edit" && tool.name === "write_file")
                return allowsNativeOutputWrite(launch.cwd, acpRecord(tool.rawInput).Path);
              return allowsAntigravityTool(tool, scoped.application.mcpServer.name, scoped.application.toolNames ?? []);
            },
          }
        : {}),
    });
  }
}

export async function antigravityApplicationAgent(
  launch: Exclude<AcpLaunchOptions, { remoteEndpoint: unknown }>,
  application: HarnessApplicationPolicy,
) {
  const name = "panda-application-" + randomUUID();
  const agents = join(launch.cwd, ".agents", "agents");
  await mkdir(agents, { recursive: true, mode: 0o700 });
  const config = {
    name,
    description: "PandaForce scoped task",
    tools:
      application.scope === "project-memory"
        ? []
        : application.nativeOutput
          ? ["send_message", "write_file"]
          : ["send_message"],
    mainAgent: true,
    subagent: false,
    inheritCustomizations: false,
    inheritMcp: false,
    commandExecutionPolicy: "off",
  };
  const frontmatter = Object.entries(config).map(([key, value]) => key + ": " + JSON.stringify(value));
  await writeFile(join(agents, name + ".md"), ["---", ...frontmatter, "---", application.instructions].join("\n"), {
    mode: 0o600,
  });
  return new AntigravityHarnessAgent("socketPath" in launch ? { ...launch, scopedAgent: name } : launch, "ask", {
    name,
    application,
  });
}

/** ACP 1.6 wraps MCP calls. Only authorize a single call to a tool leased for this run. */
export function allowsAntigravityTool(tool: Record<string, unknown>, server: string, names: readonly string[]) {
  if (tool.kind === "execute" && tool.name === "call_mcp_tool") {
    const input = acpRecord(tool.rawInput),
      args = acpRecord(tool.args);
    return (
      input.ServerName === server &&
      args.ServerName === server &&
      typeof input.ToolName === "string" &&
      names.includes(input.ToolName) &&
      args.ToolName === input.ToolName &&
      tool.title === "MCP Tool " + input.ToolName
    );
  }
  const prefix = "mcp_" + server + "_";
  return (
    tool.kind === "other" &&
    typeof tool.name === "string" &&
    tool.title === "Run " + tool.name &&
    names.some((name) => tool.name === prefix + name)
  );
}
