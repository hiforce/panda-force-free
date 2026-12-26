import type { TransportPort } from "../contracts/runtime-ports.js";
import type { TransportHandlers } from "../contracts/rpc.js";
import type { FeatureOptions } from "./ports.js";
import { createHarnessBrowserBoundary } from "../harness/boundary.js";
import { checkAuthentication } from "../core/http-client.js";
import { createTransport } from "../transport/index.js";
// Transport produces envelopes; the application attaches one router after assembly.
export function assembleTransport({
  t,
  state,
  mutations,
}: FeatureOptions<"state" | "mutations" | "t", never, "transport">): TransportPort {
  let router: TransportHandlers | null = null;
  const harness = createHarnessBrowserBoundary();
  const transport = createTransport({
    onMessage: (message) => router?.envelope(message),
    setStatus: (kind, text) => router?.status(kind, text),
    onAuthCheck: () => checkAuthentication(),
    onSseDisrupted: () => router?.disrupted(),
    translate: t,
    state,
    mutations,
  });
  return {
    connect: transport.connect,
    rpc: (method, params) => harness.rpc(method, params, transport.rpc),
    postBridge: (path, payload, signal) =>
      harness.post(path, payload, () => transport.postBridge(path, payload, signal)),
    attachHarness: harness.attach,
    syncHarnessRoute: harness.syncRoute,
    harnessControls: harness.controls,
    applyHarnessPermission: harness.applyPermission,
    applyHarnessRuntime: harness.applyRuntime,
    harnessAvailable: harness.available,
    harnessManaged: harness.managed,
    canSteerTurn: (turnId) => !harness.managed() || harness.canSteer(turnId),
    harnessContext: harness.context,
    sessionModelContext: harness.sessionModelContext,
    respondToEngine: transport.respondToEngine,
    clearTransportReconnectTimer: transport.clearTransportReconnectTimer,
    resetReconnectBackoff: transport.resetReconnectBackoff,
    attach(handlers) {
      if (router) throw new Error("Transport router already attached");
      router = Object.freeze({ ...handlers });
    },
  };
}
