import { randomUUID } from "node:crypto";
import { link, lstat, open, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { assistantKey, CliError, cliObject, cliText } from "../shared/cli/contracts.js";
import type { PandaClient } from "./client.js";

export async function issueAssistantKey(client: PandaClient, args: Record<string, unknown>, output: unknown) {
  const path = resolve(cliText(output, 4096));
  if (
    await lstat(path).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    })
  )
    throw new CliError("conflict", 409);
  const temporary = join(dirname(path), ".panda-key-" + randomUUID());
  const file = await open(temporary, "wx", 0o600);
  try {
    const result = await client.execute("assistants.keys.issue", args);
    const { key, secret } = cliObject(result.data, ["key", "secret"]);
    await file.writeFile(assistantKey(secret) + "\n", "utf8");
    await file.sync();
    await file.close();
    try {
      await link(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new CliError("conflict", 409);
      throw error;
    }
    return { schema: 1, requestId: result.requestId, data: { key, path } };
  } finally {
    await file.close().catch(() => {});
    await rm(temporary).catch(() => {});
  }
}
