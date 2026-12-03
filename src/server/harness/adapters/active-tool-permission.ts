import { DeferredHarnessReply } from "./stdio.js";

/** Binds application permission to the owning turn through the wire response. */
export async function activeToolPermission(
  isActive: () => boolean,
  authorize: () => boolean | undefined | Promise<boolean | undefined>,
  outcome: (allowed: boolean) => unknown,
) {
  const allowed = isActive() && (await authorize());
  return new DeferredHarnessReply(() => outcome(Boolean(allowed) && isActive()));
}
