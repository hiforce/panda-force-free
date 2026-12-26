import type { CommandsPort } from "../contracts/composer-ports.js";
import { parseSlashCommand } from "./command-catalog.js";
import type { FeatureOptions } from "./ports.js";

type LocalCommandOptions = FeatureOptions<
  "viewUpdates" | "state" | "$" | "t",
  "composer" | "models" | "workspace" | "notices",
  "commands"
> & { openModelSettings(): void };
type NativeCommandOptions = FeatureOptions<"sessions" | "t", "transport" | "notices" | "navigation", "commands">;
type CommandOptions = LocalCommandOptions & NativeCommandOptions & FeatureOptions<never, "goals", "commands">;

function parseGoalCommand(text: string): ReturnType<CommandsPort["parseGoalCommand"]> {
  const match = String(text || "")
    .trim()
    .match(/^\/goal(?:\s+(.*))?$/is);
  if (!match) return null;
  const objective = (match[1] || "").trim();
  const action = objective.toLowerCase();
  if (["pause", "resume", "clear"].includes(action)) return { command: action, objective: "" };
  return { command: "set", objective };
}

function localSlashCommands({
  state,
  t,
  $,
  viewUpdates,
  composerPort,
  modelsPort,
  workspacePort,
  noticesPort,
  openModelSettings,
}: LocalCommandOptions): CommandsPort["handleLocalSlashCommand"] {
  return (command) => {
    if (command === "plan") {
      composerPort.setPlanMode(!state.planMode);
      $("#prompt").value = "";
      viewUpdates.request("composerLayout");
    } else if (command === "model" || command === "reasoning") {
      if (state.active?.id) openModelSettings();
      else modelsPort.openModelMenu();
    } else if (command === "project") {
      workspacePort.openFolderPicker();
    } else if (command === "status") {
      noticesPort.toast(
        state.active?.id ? t("composer.taskIdentity", { id: state.active.id }) : t("composer.noActiveTask"),
      );
    } else if (command === "init") {
      noticesPort.toast(t("composer.initBridgeRequired"));
    } else if (command === "mcp") {
      noticesPort.toast(t("composer.mcpSurfaceRequired"));
    }
  };
}

function nativeSlashCommands({
  t,
  sessions,
  transportPort,
  noticesPort,
  navigationPort,
}: NativeCommandOptions): CommandsPort["submitNativeSlashCommand"] {
  return async (thread, command) => {
    if (!thread?.id) {
      noticesPort.toast(t("workbench.startATaskFirst"));
      return;
    }
    if (command === "compact") {
      await transportPort.rpc("thread/compact/start", { threadId: thread.id });
      noticesPort.toast(t("composer.compactionStarted"));
      return;
    }
    if (command === "review") {
      await transportPort.rpc("review/start", {
        threadId: thread.id,
        target: { type: "uncommittedChanges" },
        delivery: "inline",
      });
      noticesPort.toast(t("composer.reviewStarted"));
      return;
    }
    if (command === "fork") {
      const result = await transportPort.rpc("thread/fork", { threadId: thread.id, excludeTurns: true });
      if (result?.thread?.id) {
        sessions.addSummary(result.thread);
        await navigationPort.openThread(result.thread.id);
      }
      return;
    }
    noticesPort.toast(
      command === "side"
        ? "Side tasks require the native side-task bridge"
        : command === "fast"
          ? "Fast mode requires native model controls"
          : "Feedback requires the native feedback bridge",
    );
  };
}

// Dispatches explicit local, native and Goal commands without owning composer drafts.
export function assembleCommands(options: CommandOptions): CommandsPort {
  return {
    submitGoalCommand: (...args) => options.goalsPort.submitGoalCommand(...args),
    submitNativeSlashCommand: nativeSlashCommands(options),
    parseGoalCommand,
    parseNativeSlashCommand: (text) => parseSlashCommand(text, "native"),
    parseLocalSlashCommand: (text) => parseSlashCommand(text, "local"),
    handleLocalSlashCommand: localSlashCommands(options),
  };
}
