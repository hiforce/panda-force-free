import { readFile, writeFile } from "node:fs/promises";
import { CLI_COMMANDS, cliCommandFlag } from "../../src/shared/cli/commands.js";
import { CLI_LOCAL_COMMANDS } from "../../src/shared/cli/local-commands.js";
import { CLI_EXPORTS, CLI_UPLOADS, cliUploadCommands } from "../../src/shared/cli/transfers.js";
import { CLI_VERSION } from "../../src/shared/cli/version.js";

const root = new URL("../../", import.meta.url);
const localizedDocs = "panda-docs/i18n/zh-Hans/docusaurus-plugin-content-docs/current";
const groups = [
  [
    "Client and system",
    "客户端与系统管理",
    ["register", "auth", "doctor", "guide", "help", "version", "system", "integrations", "mcp", "media"],
  ],
  ["Skills and templates", "技能与模板", ["skills", "templates"]],
  ["Assistants and Bot tasks", "助理管理与使用", ["assistants"]],
  ["Projects and workspace files", "项目与工作区文件", ["projects", "workspace"]],
  ["Documents, sources and assets", "文档、来源和材料", ["spaces", "documents", "sources", "assets"]],
  ["Search, knowledge and memory", "搜索、知识与记忆", ["search", "knowledge", "memory"]],
  ["Creations and jobs", "创作与任务", ["creations", "jobs", "artifacts"]],
  ["Sessions", "会话", ["sessions"]],
  ["Builds and publishing", "构建与发布", ["builds", "publish"]],
];

const commands = CLI_COMMANDS.map((spec) => ({ ...spec, name: spec.words.join(" ") }));
for (const [syntax, summary] of CLI_LOCAL_COMMANDS) {
  if (syntax.startsWith("integrations install|inspect|uninstall ")) {
    for (const action of ["install", "inspect", "uninstall"]) {
      commands.push({
        name: "integrations " + action,
        syntax: syntax.replace("install|inspect|uninstall", action),
        summary,
      });
    }
    continue;
  }
  const name = syntax.split(/ (?:\[?--|PROFILE$)/u, 1)[0];
  const upload = cliUploadCommands[name];
  const capability = upload
    ? CLI_UPLOADS[upload].capability
    : {
        "artifacts download": "content:read",
        "workspace files download": "workspace:read",
        "skills export": CLI_EXPORTS.skill.capability,
        "templates export": CLI_EXPORTS.template.capability,
      }[name];
  commands.push({ name, syntax, summary, capability });
}
if (new Set(commands.map(({ name }) => name)).size !== commands.length)
  throw new Error("The public CLI catalog contains duplicate command names");
const knownRoots = new Set(groups.flatMap(([, , roots]) => roots));
if (commands.some(({ name }) => !knownRoots.has(name.split(" ")[0])))
  throw new Error("Public CLI command is missing a reference section");

const code = (value) => "`" + value.replaceAll("|", "\\|") + "`";
const inputFields = new Set(["payload", "answers", "draft"]);
const usesInputFile = (command) => command.required?.some((key) => inputFields.has(key));
function usage(command) {
  if (command.syntax) return code("panda " + command.syntax);
  const flags = usesInputFile(command)
    ? ["--input FILE"]
    : command.required.map((key) => "--" + cliCommandFlag(command, key) + " VALUE");
  if (command.id === "assistants.keys.issue") flags.push("--out FILE");
  return code(["panda " + command.name, ...flags].join(" "));
}

function description(command, chinese) {
  const summary = command.summary.replaceAll("|", "\\|");
  if (!command.fields?.length) return summary;
  if (usesInputFile(command)) {
    const fields = command.fields.map((key) =>
      command.required.includes(key) ? code(key) : code(key) + (chinese ? "（可选）" : " (optional)"),
    );
    return summary + (chinese ? " 输入字段 " : " JSON fields ") + fields.join(", ") + ".";
  }
  const optional = command.fields.filter((key) => !command.required.includes(key));
  if (!optional.length) return summary;
  const flags = optional.map((key) =>
    inputFields.has(key) ? code("--input FILE") + " (" + code(key) + ")" : code("--" + cliCommandFlag(command, key)),
  );
  return summary + (chinese ? " 可选参数 " : " Optional flags ") + flags.join(", ") + ".";
}

function reference(heading, chinese) {
  const result = [
    heading,
    "",
    chinese
      ? "本节按 Panda CLI " +
        CLI_VERSION +
        " 的公开命令定义生成，共 " +
        commands.length +
        " 条。表中列出基本调用形式和注册权限。运行 `panda guide --json` 查看完整参数类型和 JSON Schema。命令说明使用注册表中的原文。"
      : "Generated from the Panda CLI " +
        CLI_VERSION +
        " public registry. The " +
        commands.length +
        " commands below show the basic invocation and client capability. Run `panda guide --json` for argument types and JSON Schema.",
    "",
    chinese
      ? "助理任务调用使用对应 Bot 的任务 Key。标有 `—` 的命令没有独立的 CLI 能力项，仍须满足相关的登录或本地文件要求。"
      : "Assistant task calls require the Bot's task key. A dash means there is no separate CLI capability entry. The command's authentication or local file requirements still apply.",
    "",
  ];
  for (const [englishTitle, chineseTitle, roots] of groups) {
    result.push(
      "### " + (chinese ? chineseTitle : englishTitle),
      "",
      chinese ? "| 命令 | CLI 能力标识 | 用途 |" : "| Command | CLI capability | Purpose |",
      "| --- | --- | --- |",
    );
    for (const command of commands.filter(({ name }) => roots.includes(name.split(" ")[0]))) {
      const capabilities = [command.capability, command.semanticCapability].filter(Boolean).map(code);
      result.push(
        "| " +
          usage(command) +
          " | " +
          (capabilities.join(" / ") || "—") +
          " | " +
          description(command, chinese) +
          " |",
      );
    }
    result.push("");
  }
  return result.join("\n");
}

for (const [path, heading, chinese] of [
  ["panda-docs/docs/panda-cli.md", "## Command reference", false],
  [localizedDocs + "/panda-cli.md", "## 命令速查", true],
]) {
  const url = new URL(path, root);
  const original = await readFile(url, "utf8");
  const start = original.indexOf("\n" + heading + "\n");
  if (start < 0) throw new Error(path + " is missing its command reference heading");
  const rendered = original.slice(0, start + 1) + reference(heading, chinese);
  if (process.argv.includes("--check")) {
    if (rendered !== original) throw new Error(path + " command reference is out of date");
  } else if (rendered !== original) await writeFile(url, rendered);
}
