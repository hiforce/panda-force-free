import { assembleTurnFrames } from "../application/turn-frames.js";
import { assembleTransport } from "../application/transport-service.js";
import { assembleDelivery } from "../application/delivery.js";
import { assembleIdentity } from "../application/identity.js";
import { assembleRepositories } from "../application/repositories.js";
import { assembleTiming } from "../application/timing.js";
import { assembleViewport } from "../application/viewport.js";
import { assembleNotices } from "../application/notices.js";
import { assembleImages } from "../application/images.js";
import { assembleClipboard } from "../application/clipboard.js";
import type { ApplicationPorts } from "../application/ports.js";

/** Initializes the session transport, identity, persistence and presentation ports before features connect. */
export function assembleSessionFoundation(environment: ApplicationPorts["environment"]) {
  const turnFrames: ApplicationPorts["turnFrames"] = Object.freeze(
    assembleTurnFrames({
      state: environment.stateFor("turnFrames").state,
      mutations: environment.stateFor("turnFrames").mutations,
      $: environment.$,
    }),
  );
  const transport: ApplicationPorts["transport"] = Object.freeze(
    assembleTransport({
      t: environment.t,
      state: environment.stateFor("transport").state,
      mutations: environment.stateFor("transport").mutations,
    }),
  );
  const notices: ApplicationPorts["notices"] = Object.freeze(
    assembleNotices({
      mutations: environment.stateFor("notices").mutations,
      $: environment.$,
      state: environment.stateFor("notices").state,
      t: environment.t,
    }),
  );
  const delivery: ApplicationPorts["delivery"] = Object.freeze(
    assembleDelivery({
      selection: environment.selection,
      viewUpdates: environment.viewUpdates,
      state: environment.stateFor("delivery").state,
      noticesPort: notices,
      $: environment.$,
    }),
  );
  const identity: ApplicationPorts["identity"] = Object.freeze(
    assembleIdentity({
      mutations: environment.stateFor("identity").mutations,
      deliveryPort: delivery,
      state: environment.stateFor("identity").state,
    }),
  );
  const repositories: ApplicationPorts["repositories"] & { restoreSidebar(): void } = Object.freeze(
    assembleRepositories({
      mutations: environment.stateFor("repositories").mutations,
      sessions: environment.sessions,
      identity: environment.identityKey,
    }),
  );
  const timing: ApplicationPorts["timing"] = Object.freeze(
    assembleTiming({
      renderBatch: environment.renderBatch,
      mutations: environment.stateFor("timing").mutations,
      i18n: environment.i18n,
      state: environment.stateFor("timing").state,
      t: environment.t,
    }),
  );
  const viewport: ApplicationPorts["viewport"] = Object.freeze(assembleViewport({ $: environment.$ }));
  const images: ApplicationPorts["images"] = Object.freeze(assembleImages({ $: environment.$ }));
  const clipboard: ApplicationPorts["clipboard"] = Object.freeze(
    assembleClipboard({ t: environment.t, noticesPort: notices }),
  );
  return { turnFrames, transport, delivery, identity, repositories, timing, viewport, notices, images, clipboard };
}
