import type { IncomingMessage, ServerResponse } from "node:http";
import {
  CliError,
  cliGrantAllowsProject,
  cliId,
  cliObject,
  cliText,
  type CliGrant,
} from "../../../shared/cli/contracts.js";
import {
  CLI_EXPORTS,
  CLI_TRANSFER_METADATA_BYTES,
  CLI_UPLOADS,
  cliExportKind,
  cliUploadKind,
} from "../../../shared/cli/transfers.js";
import {
  readRequestBytes,
  releaseRequestBytes,
  RequestBodyError as BinaryBodyError,
} from "../../security/request-bytes.js";
import type { CliContentCommands } from "../commands.js";

export type CliAuthenticate = () => Promise<CliGrant>;

async function uploadBytes(request: IncomingMessage, maxBytes: number) {
  if (request.headers["content-type"] !== "application/octet-stream") throw new CliError("invalidInput");
  const limit = maxBytes + CLI_TRANSFER_METADATA_BYTES + 4;
  if (Number(request.headers["content-length"]) > limit) throw new CliError("limit", 413);
  let payload: Buffer;
  try {
    payload = await readRequestBytes(request, limit);
  } catch (error) {
    if (error instanceof BinaryBodyError && error.status === 413) throw new CliError("limit", 413);
    throw error;
  } finally {
    releaseRequestBytes(request);
  }
  if (payload.length < 6) throw new CliError("invalidInput");
  const length = payload.readUInt32BE(0);
  if (!length || length > CLI_TRANSFER_METADATA_BYTES || length + 4 >= payload.length)
    throw new CliError("invalidInput");
  const bytes = payload.subarray(length + 4);
  if (bytes.length > maxBytes) throw new CliError("limit", 413);
  try {
    const metadata: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(payload.subarray(4, 4 + length)),
    );
    return { metadata, bytes };
  } catch {
    throw new CliError("invalidInput");
  }
}

export async function uploadCliContent(
  request: IncomingMessage,
  commands: CliContentCommands,
  grant: CliGrant,
  authenticate: CliAuthenticate,
  signal: AbortSignal,
) {
  if (!commands.upload) throw new CliError("notFound", 404);
  const kind = cliUploadKind(request.headers["x-panda-upload-kind"]);
  const spec = CLI_UPLOADS[kind];
  const project = cliId(request.headers["x-panda-project"]);
  if (
    !cliGrantAllowsProject(grant, project) ||
    !grant.capabilities.includes(spec.capability) ||
    (!spec.scoped && project !== "personal")
  )
    throw new CliError("forbidden", 403);
  const { metadata, bytes } = await uploadBytes(request, spec.maxBytes);
  const current = await authenticate();
  if (!cliGrantAllowsProject(current, project) || !current.capabilities.includes(spec.capability))
    throw new CliError("forbidden", 403);
  signal.throwIfAborted();
  const result = await commands.upload(current.owner, project, kind, metadata, bytes, signal);
  await authenticate();
  return result;
}

function readCliArtifact(commands: CliContentCommands, grant: CliGrant, input: unknown, signal: AbortSignal) {
  const args = cliObject(input, ["schema", "project", "id", "version", "kind", "path", "sha256"]);
  if (args.schema !== 1) throw new CliError("invalidInput");
  const project = cliId(args.project);
  const workspace = args.kind === "workspace";
  const bundle = cliExportKind(args.kind);
  if (bundle && (project !== "personal" || args.path !== undefined)) throw new CliError("invalidInput");
  if (
    (workspace && (args.id !== undefined || args.version !== undefined)) ||
    (!workspace && !bundle && (args.kind !== undefined || args.path !== undefined || args.sha256 !== undefined))
  )
    throw new CliError("invalidInput");
  const capability = bundle ? CLI_EXPORTS[bundle].capability : workspace ? "workspace:read" : "content:read";
  if (!cliGrantAllowsProject(grant, project) || !grant.capabilities.includes(capability))
    throw new CliError("forbidden", 403);
  if (bundle) {
    if (!commands.exportBundle) throw new CliError("notFound", 404);
    return commands.exportBundle(
      grant.owner,
      bundle,
      cliText(args.id, 160),
      cliText(args.version, 128),
      cliText(args.sha256, 64),
      signal,
    );
  }
  if (workspace) {
    if (!commands.workspaceDownload) throw new CliError("notFound", 404);
    return commands.workspaceDownload(grant.owner, project, args.path, args.sha256, signal);
  }
  if (!commands.artifact) throw new CliError("notFound", 404);
  return commands.artifact(grant.owner, project, cliId(args.id), cliText(args.version, 128), signal);
}

export async function sendCliArtifact(
  response: ServerResponse,
  commands: CliContentCommands,
  grant: CliGrant,
  input: unknown,
  authenticate: CliAuthenticate,
  requestId: string,
  signal: AbortSignal,
) {
  const artifact = await readCliArtifact(commands, grant, input, signal);
  await authenticate();
  if (signal.aborted) return;
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    "content-length": artifact.bytes.byteLength,
    "x-content-type-options": "nosniff",
    "x-panda-sha256": artifact.sha256,
    "x-panda-request-id": requestId,
  });
  response.end(artifact.bytes);
}
