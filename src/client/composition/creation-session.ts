import { creationSessionRoute } from "../navigation/creation-session-route.js";
import { CreationSessionWorkspace } from "../creation/session-workspace.js";
import type { ActiveCreationSession } from "../contracts/session-workspace.js";

export function createCreationSessionHost() {
  let session: CreationSessionWorkspace | undefined;
  const current: ActiveCreationSession = () => (creationSessionRoute() ? (session ?? null) : null);

  function mount(...options: ConstructorParameters<typeof CreationSessionWorkspace>) {
    if (session) throw new Error("The creation session has already been mounted");
    session = new CreationSessionWorkspace(...options);
    return session;
  }
  return { current, mount };
}
