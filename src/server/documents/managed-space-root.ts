import { rmSync } from "node:fs";
import { isMetadataPending } from "../../shared/async-value.js";
import type { StorageValue } from "../../shared/storage/session.js";

/** Only remove a native store's new source root after the same write lock confirms there is no committed space. */
export function persistManagedSpace<T>(
  root: string,
  work: () => StorageValue<T>,
  confirmMissing?: () => Promise<boolean>,
): StorageValue<T> {
  const failed = (error: unknown) => {
    if (confirmMissing)
      return confirmMissing()
        .catch(() => false)
        .then((missing) => {
          if (missing) rmSync(root, { recursive: true, force: true });
          throw error;
        });
    rmSync(root, { recursive: true, force: true });
    throw error;
  };
  try {
    const value = work();
    return isMetadataPending(value) ? Promise.resolve(value).catch(failed) : value;
  } catch (error) {
    return failed(error);
  }
}
