import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename } from "node:path";
import { CliError, cliId, cliObject, cliText } from "../shared/cli/contracts.js";
import { CLI_TRANSFER_METADATA_BYTES, CLI_UPLOADS, type CliUploadKind } from "../shared/cli/transfers.js";
import type { PandaClient } from "./client.js";

export async function cliUpload(
  client: PandaClient,
  kind: CliUploadKind,
  flags: Record<string, string | boolean>,
  readInput: (file: string) => Promise<unknown>,
) {
  const path = cliText(flags.file, 4096);
  const project = kind === "asset" ? cliId(flags.project) : "personal";
  const metadata = Buffer.from(
    JSON.stringify({
      ...(flags.input === undefined
        ? {}
        : cliObject(
            await readInput(cliText(flags.input, 4096)),
            kind === "asset"
              ? ["id", "operationId", "expectedVersion", "kind", "title", "locale"]
              : ["selected", "approval"],
          )),
      name: basename(path),
    }),
  );
  if (metadata.length > CLI_TRANSFER_METADATA_BYTES) throw new CliError("limit", 413);
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile()) throw new CliError("invalidInput");
    if (!before.size || before.size > CLI_UPLOADS[kind].maxBytes) throw new CliError("limit", 413);
    const input = Buffer.alloc(4 + metadata.length + before.size);
    input.writeUInt32BE(metadata.length);
    metadata.copy(input, 4);
    await file
      .read({ buffer: input, offset: 4 + metadata.length, length: before.size, position: 0 })
      .then(async ({ bytesRead }) => {
        const after = await file.stat();
        if (
          bytesRead !== before.size ||
          after.size !== before.size ||
          after.mtimeMs !== before.mtimeMs ||
          after.ctimeMs !== before.ctimeMs
        )
          throw new CliError("conflict", 409);
      });
    return await client.upload(project, kind, input);
  } finally {
    await file.close();
  }
}
