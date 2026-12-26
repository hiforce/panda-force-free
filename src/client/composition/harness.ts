import { mountComposerMemoryMode } from "../composer/memory-mode.js";
import type { EnvironmentPort, TransportPort } from "../contracts/runtime-ports.js";
import { createHarnessController } from "../harness/controller.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";

type HarnessSessionOptions = Omit<
  Parameters<typeof createHarnessController>[0],
  "t" | "state" | "subscribe" | "memoryMode" | "creationKey"
> & {
  environment: Pick<EnvironmentPort, "$" | "i18n" | "t" | "stateFor" | "stateDomains">;
  transport: Pick<TransportPort, "attachHarness">;
};

export function assembleHarnessSession({ environment, transport, ...options }: HarnessSessionOptions) {
  const { $, t, stateFor, stateDomains, i18n } = environment;
  const memoryMode = mountComposerMemoryMode($("#prompt"), stateFor("composer").state, t);
  const harness = createHarnessController({
    ...options,
    creationKey: () => creationSessionRoute()?.key ?? null,
    t,
    state: stateFor("harness").state,
    subscribe: stateDomains.subscribe,
    memoryMode,
  });
  memoryMode.bind(harness.sync);
  transport.attachHarness(harness.boundary);
  const localeSubscription = i18n.subscribe(() => harness.localize());
  const pageClosed = (event: PageTransitionEvent) => {
    if (event.persisted) return;
    window.removeEventListener("pagehide", pageClosed);
    localeSubscription();
    harness.destroy();
  };
  window.addEventListener("pagehide", pageClosed);
  harness.bind();
}
