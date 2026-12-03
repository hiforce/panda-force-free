import { composerGadget } from "./composer.js";
import { recentGadget } from "./recent.js";
import { attentionGadget } from "./attention.js";
import { projectsGadget } from "./projects.js";
import { skillsGadget } from "./skills.js";
import { botsGadget } from "./bots.js";
import { creationsGadget } from "./creations.js";
import type { SystemGadgetPorts } from "./ports.js";
import type { GadgetRegistry } from "../../../server/gadget/registry.js";
/** Composition entry: default gadgets follow the same registration contract as extensions. */
export function registerSystemGadgets(registry: GadgetRegistry, ports: SystemGadgetPorts) {
  registry.register(composerGadget(ports));
  registry.register(creationsGadget());
  registry.register(recentGadget(ports));
  registry.register(attentionGadget(ports));
  registry.register(projectsGadget(ports));
  registry.register(skillsGadget(ports));
  registry.register(botsGadget(ports));
}
