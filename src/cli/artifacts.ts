import { createHash, randomUUID } from "node:crypto";
import { link, open, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { CliError, cliId, cliText } from "../shared/cli/contracts.js";
import { CREATIVE_ASSET_LIMITS } from "../shared/creative/assets.js";
import { CLI_EXPORTS, type CliExportKind } from "../shared/cli/transfers.js";
import type { PandaClient } from "./client.js";

export function downloadArtifact(client: PandaClient, flags: Record<string, string | boolean>, workspace = false) {
  const project = cliId(flags.project);
  const source = workspace
    ? { kind: "workspace" as const, path: cliText(flags.path, 4096), sha256: cliText(flags.sha256, 64) }
    : { id: cliId(flags.id), version: cliText(flags.version, 128) };
  if ("sha256" in source && !/^[a-f0-9]{64}$/.test(source.sha256!)) throw new CliError("invalidInput");
  return downloadVerified(client, { project, ...source }, cliText(flags.out, 4096));
}

export function exportBundle(client: PandaClient, kind: CliExportKind, flags: Record<string, string | boolean>) {
  const sha256 = cliText(flags.sha256, 64);
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new CliError("invalidInput");
  return downloadVerified(
    client,
    { kind, project: "personal", id: cliText(flags.id, 160), version: cliText(flags["source-version"], 128), sha256 },
    cliText(flags.out, 4096),
    CLI_EXPORTS[kind].maxBytes,
  );
}

async function downloadVerified(
  client: PandaClient,
  source: Parameters<PandaClient["download"]>[0],
  output: string,
  maxBytes: number = CREATIVE_ASSET_LIMITS.sourceBytes,
) {
  const path = resolve(output);
  const temporary = join(dirname(path), ".panda-download-" + randomUUID());
  const file = await open(temporary, "wx", 0o600);
  try {
    const response = await client.download(source);
    const digest = response.headers.get("x-panda-sha256");
    const length = Number(response.headers.get("content-length"));
    if (
      !digest ||
      !/^[a-f0-9]{64}$/.test(digest) ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      length > maxBytes ||
      ("path" in source && digest !== source.sha256) ||
      !response.body
    ) {
      await response.body?.cancel().catch(() => {});
      throw new CliError("unavailable", 503);
    }
    const reader = response.body.getReader(),
      hash = createHash("sha256");
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > length) throw new CliError("conflict", 409);
        hash.update(value);
        await file.writeFile(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    if (size !== length || hash.digest("hex") !== digest) throw new CliError("conflict", 409);
    await file.sync();
    await file.close();
    try {
      await link(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new CliError("conflict", 409);
      throw error;
    }
    return {
      schema: 1,
      requestId: response.headers.get("x-panda-request-id"),
      data: {
        ...("id" in source ? { id: source.id, version: source.version } : { sourcePath: source.path }),
        sha256: digest,
        bytes: size,
        path,
      },
    };
  } finally {
    await file.close().catch(() => {});
    await rm(temporary).catch(() => {});
  }
}
