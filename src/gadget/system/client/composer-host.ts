import { mountRegisteredGadget } from "../../../client/gadget/embedded.js";
import type { ClientGadgetRegistry } from "../../../client/gadget/contracts.js";
import type { Translate } from "../../../shared/i18n/messages.js";
import type { ComposerCapability } from "../../sdk/client/capabilities.js";
import { setMessageHtml } from "../../../client/i18n/index.js";
import type { ComposerMount } from "../../../client/contracts/workbench.js";
/** Entry points supply scope and lifecycle; all UI and actions come from the registered system composer. */
export function systemComposerMount(
  registry: ClientGadgetRegistry,
  capabilities: ReadonlyMap<string, unknown>,
  t: Translate,
  locale: () => string,
  access: {
    identity: string;
    navigate(path: string): void;
    composer(project: string, closed: () => void): ComposerCapability;
  },
): ComposerMount {
  return (host, project, closed, options) => {
    const scoped = new Map(capabilities).set("panda.composer", access.composer(project, closed));
    const mount = (target: HTMLElement, type: string) =>
      mountRegisteredGadget(target, registry, type, {
        id: type.slice("system.".length) + ":" + project,
        identity: access.identity,
        t,
        locale,
        navigate: access.navigate,
        capabilities: scoped,
      });
    if (!options?.activity) return mount(host, "system.composer");
    host.classList.add("creation-entry");
    setMessageHtml(host, "<div data-creation-entry-composer></div><div data-creation-entry-activity></div>");
    const composer = mount(host.querySelector<HTMLElement>("[data-creation-entry-composer]")!, "system.composer"),
      activity = mount(host.querySelector<HTMLElement>("[data-creation-entry-activity]")!, "system.creations");
    return {
      update() {
        composer.update();
        activity.update();
      },
      dispose() {
        composer.dispose();
        activity.dispose();
        host.replaceChildren();
        host.classList.remove("creation-entry");
      },
    };
  };
}
