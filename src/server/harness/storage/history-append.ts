import { openHistoryFile } from "./history-archive.js";
import { HarnessTimeIndex } from "./time-index.js";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { resolve } from "node:path";
import { HarnessError, type HarnessHistoryEvent } from "../../../shared/harness/contracts.js";
export async function appendHistory(
  path: string,
  bytes: number,
  events: readonly HarnessHistoryEvent[],
  { body, times }: { body: Buffer; times: number[] },
) {
  const live = await openHistoryFile(path, true);
  const { file, base } = live;
  try {
    const size = await live.size();
    if (size < bytes) throw new HarnessError("historyCorrupt", 503);
    // Bytes beyond the committed metadata offset belong to an interrupted transaction.
    if (size > bytes) await file.truncate(bytes - base);
    let written = 0;
    while (written < body.length) {
      const result = await file.write(body, written, body.length - written, bytes - base + written);
      if (!result.bytesWritten) throw new HarnessError("unavailable", 503);
      written += result.bytesWritten;
    }
    await file.sync();
    if (events.length)
      await new HarnessTimeIndex(path + ".time-index").append(bytes, {
        start: bytes,
        end: bytes + body.length,
        firstSeq: events[0]!.seq,
        lastSeq: events.at(-1)!.seq,
        from: Math.min(...times),
        to: Math.max(...times),
      });
    const directory = await open(resolve(path, ".."), constants.O_RDONLY);
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
    return bytes + body.length;
  } finally {
    await file.close();
  }
}
