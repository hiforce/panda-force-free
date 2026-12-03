import { CLI_VERSION } from "../shared/cli/version.js";
import type { Readable, Writable } from "node:stream";
import { CLI_MCP_COMMANDS, cliCommandAnnotations } from "../shared/cli/commands.js";
import { cliCommandSchema, cliCommandArguments, cliCommandAllowed } from "../shared/cli/schema.js";
import { CliError, cliObject, type CliCapability } from "../shared/cli/contracts.js";
import type { PandaClient } from "./client.js";
const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
type McpClient = Pick<PandaClient, "request" | "execute">;
type McpGrant = { capabilities: readonly CliCapability[] };
async function* boundedLines(input: Readable) {
  let pending = Buffer.alloc(0);
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);
    if (bytes.length > 1024 * 1024) throw new CliError("limit", 413);
    pending = Buffer.concat([pending, bytes]);
    let at: number;
    while ((at = pending.indexOf(10)) >= 0) {
      if (at > 1024 * 1024) throw new CliError("limit", 413);
      yield pending.subarray(0, at).toString("utf8");
      pending = pending.subarray(at + 1);
    }
    if (pending.length > 1024 * 1024) throw new CliError("limit", 413);
  }
  if (pending.length) yield pending.toString("utf8");
}
function parseRequest(line: string) {
  if (Buffer.byteLength(line) > 1024 * 1024) throw new CliError("limit", 413);
  const request = cliObject(JSON.parse(line), ["jsonrpc", "id", "method", "params"]);
  if (
    request.jsonrpc !== "2.0" ||
    typeof request.method !== "string" ||
    (request.id !== undefined && typeof request.id !== "number" && typeof request.id !== "string")
  )
    throw new CliError("invalidInput");
  return { id: request.id, method: request.method, params: request.params };
}

const listTools = (capabilities: readonly CliCapability[]) => ({
  tools: CLI_MCP_COMMANDS.filter((spec) => cliCommandAllowed(spec, {}, capabilities)).map((spec) => ({
    name: "panda_" + spec.id.replaceAll(".", "_"),
    description: spec.summary,
    inputSchema: cliCommandSchema(spec, capabilities),
    annotations: cliCommandAnnotations(spec),
  })),
});

async function callTool(client: McpClient, params: unknown, grant: McpGrant) {
  const p = cliObject(params, ["name", "arguments", "_meta"]),
    spec = CLI_MCP_COMMANDS.find((spec) => "panda_" + spec.id.replaceAll(".", "_") === p.name);
  if (!spec) throw new CliError("notFound", 404);
  try {
    const args = cliCommandArguments(spec, p.arguments);
    if (!cliCommandAllowed(spec, args, grant.capabilities)) throw new CliError("forbidden", 403);
    return { content: [{ type: "text", text: JSON.stringify(await client.execute(spec.id, args)) }] };
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({ error: { code: error instanceof CliError ? error.code : "unavailable" } }),
        },
      ],
    };
  }
}

async function dispatchRequest(
  request: ReturnType<typeof parseRequest>,
  client: McpClient,
  grant: McpGrant,
  protocol: { negotiated: boolean; initialized: boolean },
) {
  const { id, method, params } = request;
  if (method === "initialize") {
    const p = cliObject(params, ["protocolVersion", "capabilities", "clientInfo"]);
    protocol.negotiated = true;
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: versions.includes(String(p.protocolVersion)) ? p.protocolVersion : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: "panda", version: CLI_VERSION },
      },
    };
  }
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (!protocol.initialized) throw new CliError("invalidInput");
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: listTools(grant.capabilities) };
  if (method === "tools/call") return { jsonrpc: "2.0", id, result: await callTool(client, params, grant) };
  return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
}

/** Credentials remain inside the client; tool inputs and results contain no authentication material. */
export async function servePandaMcp(client: McpClient, input: Readable, output: Writable) {
  const session = await client.request("session"),
    grant = session.data as McpGrant,
    protocol = { initialized: false, negotiated: false };
  for await (const line of boundedLines(input)) {
    let id: string | number | null = null,
      response: unknown;
    try {
      const request = parseRequest(line);
      if (request.id === undefined) {
        if (request.method === "notifications/initialized" && protocol.negotiated) protocol.initialized = true;
        continue;
      }
      id = request.id;
      response = await dispatchRequest(request, client, grant, protocol);
    } catch {
      response = { jsonrpc: "2.0", id, error: { code: -32602, message: "Invalid request" } };
    }
    if (!output.write(JSON.stringify(response) + "\n"))
      await new Promise<void>((resolve) => output.once("drain", resolve));
  }
}
