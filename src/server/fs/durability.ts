import { constants } from "node:fs";
import { open } from "node:fs/promises";

export async function syncPath(path: string, flags: "r" | number = "r"): Promise<void> {
  const handle = await open(path, flags);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export function syncDirectoryNoFollow(path: string): Promise<void> {
  return syncPath(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
}
