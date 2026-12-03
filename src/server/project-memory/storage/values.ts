import { HarnessError } from "../../../shared/harness/contracts.js";
import type { StoredRecord } from "../../storage-records/contracts.js";
import { readRecord } from "../../storage-records/values.js";
export { writeRecord as save } from "../../storage-records/values.js";

export function decode<T>(row: StoredRecord | null): T | null {
  return readRecord<T>(row, () => new HarnessError("historyCorrupt", 503));
}
