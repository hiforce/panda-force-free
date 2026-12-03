import { sep } from "node:path";

/** True when `path` equals `root` or lives underneath it (both must be canonical). */
export const inside = (path: string, root: string) =>
  path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
