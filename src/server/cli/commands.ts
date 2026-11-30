import { CLI_COMMANDS, type CliCommandId } from "../../shared/cli/commands.js";
import type { CliUploadKind, CliExportKind } from "../../shared/cli/transfers.js";
import type { CliApplicationCommandId } from "../../shared/cli/application-commands.js";
import { CliError, cliGrantAllowsProject, cliId, cliObject, type CliGrant } from "../../shared/cli/contracts.js";
import { cliCommandArguments, cliCommandAllowed } from "../../shared/cli/schema.js";
export interface CliContentCommands {
  execute(owner: string, id: CliCommandId, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  application?: Partial<Record<CliApplicationCommandId, CliApplicationHandler>>;
  upload?: (
    owner: string,
    project: string,
    kind: CliUploadKind,
    metadata: unknown,
    bytes: Uint8Array,
    signal: AbortSignal,
  ) => Promise<unknown>;
  exportBundle?: (
    owner: string,
    kind: CliExportKind,
    id: string,
    version: string,
    digest: string,
    signal: AbortSignal,
  ) => Promise<{ bytes: Buffer; sha256: string }>;
  workspaceDownload?: (
    owner: string,
    project: string,
    path: unknown,
    digest: unknown,
    signal: AbortSignal,
  ) => Promise<{ bytes: Buffer; sha256: string }>;
  artifact?: (
    owner: string,
    project: string,
    id: string,
    version: string,
    signal: AbortSignal,
  ) => Promise<{ bytes: Buffer; sha256: string }>;
}
export type CliApplicationHandler = (
  grant: CliGrant,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>;
/** A closed capability map gates each use case; no generic Web or native RPC forwarding exists. */
export async function executeCliCommand(
  grant: CliGrant,
  input: unknown,
  commands: CliContentCommands,
  signal: AbortSignal,
) {
  const p = cliObject(input, ["schema", "command", "args"]);
  if (p.schema !== 1) throw new CliError("invalidInput");
  const spec = CLI_COMMANDS.find((c) => c.id === p.command);
  if (!spec) throw new CliError("notFound", 404);
  if ("capability" in spec && !grant.capabilities.includes(spec.capability)) throw new CliError("forbidden", 403);
  const args = cliCommandArguments(spec, p.args);
  if (!cliCommandAllowed(spec, args, grant.capabilities)) throw new CliError("forbidden", 403);
  if ("scope" in spec) {
    if (spec.scope === "personal" && !cliGrantAllowsProject(grant, "personal")) throw new CliError("forbidden", 403);
    if ((spec.scope === "project" || args.project !== undefined) && !cliGrantAllowsProject(grant, cliId(args.project)))
      throw new CliError("forbidden", 403);
    const handle = commands.application?.[spec.id];
    if (!handle) throw new CliError("notFound", 404);
    signal.throwIfAborted();
    return handle(grant, args, signal);
  }
  const project = "personal" in spec ? "personal" : cliId(args.project);
  if (!cliGrantAllowsProject(grant, project)) throw new CliError("forbidden", 403);
  signal.throwIfAborted();
  return commands.execute(grant.owner, spec.id, args, signal);
}
