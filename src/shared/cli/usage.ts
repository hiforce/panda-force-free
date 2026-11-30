import { cliCommandFlag, type CliCommand } from "./commands.js";
import { CLI_LOCAL_COMMANDS } from "./local-commands.js";
import { CLI_EXPORTS, CLI_UPLOADS, cliUploadCommands, type CliUploadCommand } from "./transfers.js";

export const CLI_CONNECTION_OPTIONS = "[--profile NAME] [--json]";

export const cliInputOnly = (field: string) => ["payload", "answers", "draft"].includes(field);
export const CLI_LOCAL_USAGE = CLI_LOCAL_COMMANDS.flatMap(([syntax, summary]) => {
  const name = syntax.split(/ (?:\[?--|PROFILE$)/u, 1)[0]!;
  const names = name.startsWith("integrations ")
    ? ["integrations install", "integrations inspect", "integrations uninstall"]
    : [name];
  return names.map((name) => {
    const upload = cliUploadCommands[name as CliUploadCommand];
    const capability = upload
      ? CLI_UPLOADS[upload].capability
      : {
          "artifacts download": "content:read",
          "workspace files download": "workspace:read",
          "skills export": CLI_EXPORTS.skill.capability,
          "templates export": CLI_EXPORTS.template.capability,
        }[name];
    const invocation = syntax.replace("install|inspect|uninstall", name.split(" ")[1] ?? "");
    const options = name.startsWith("assistants tasks ") ? " [--base-url URL --assistant CODE]" : "";
    const terminalOptions =
      name === "guide"
        ? " [--json | --format html]"
        : name === "mcp serve"
          ? " [--profile NAME]"
          : ["auth profiles", "auth use", "help", "version"].includes(name)
            ? " [--json]"
            : " " + CLI_CONNECTION_OPTIONS;
    return {
      name,
      summary,
      capability,
      usage: ["panda " + (name === "guide" ? name : invocation) + options + terminalOptions],
    };
  });
});

export function cliCommandUsage(spec: CliCommand) {
  const name = "panda " + spec.words.join(" ");
  const options = CLI_CONNECTION_OPTIONS;
  const required = new Set<string>(spec.required);
  const outputFile = spec.id === "assistants.keys.issue" ? ["--out FILE"] : [];
  const fields = spec.fields.filter(
    (field) => !cliInputOnly(field) && !("legacyProject" in spec && field === "project"),
  );
  const flag = (field: string) => {
    const value =
      "--" + cliCommandFlag(spec, field) + ("stdinSecret" in spec && spec.stdinSecret === field ? "" : " VALUE");
    return required.has(field) ? value : "[" + value + "]";
  };
  const usage: string[] = [];
  if (!spec.required.some(cliInputOnly)) usage.push([name, ...fields.map(flag), ...outputFile, options].join(" "));
  if (!("stdinSecret" in spec) && spec.fields.length)
    usage.push([name, "--input FILE", ...outputFile, options].join(" "));
  if (spec.id === "sources.ingest") usage.push(name + " --project PROJECT --file FILE --input METADATA " + options);
  return usage;
}
