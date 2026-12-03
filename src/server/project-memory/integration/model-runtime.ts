import type { ApplicationRuntimePort } from "../../engines/application-tools/runtime-port.js";
import { isolatedApplicationEngines } from "../../engines/application-tools/factory.js";
import { createMemoryModelReview } from "../model-review.js";

export function harnessMemoryModels(
  runtimes: () => ApplicationRuntimePort,
  options: Omit<Parameters<typeof isolatedApplicationEngines>[0], "runtimes" | "purpose">,
) {
  return createMemoryModelReview({
    resolve: (owner, selection) => runtimes().resolve(owner, selection, "project-memory"),
    select(owner, selection) {
      const engines = isolatedApplicationEngines({ ...options, runtimes: runtimes(), purpose: "project-memory" });
      return engines.select({ ...selection, engineId: "harness-" + selection.runtimeId }, owner);
    },
  });
}
