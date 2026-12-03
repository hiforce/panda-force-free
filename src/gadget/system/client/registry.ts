import { register as composer, type ComposerView } from "./composer.js";
import { register as recent } from "./recent.js";
import { register as attention } from "./attention.js";
import { register as projects } from "./projects.js";
import { register as skills } from "./skills.js";
import { register as bots } from "./bots.js";
import { register as creations } from "./creations.js";
import { ClientGadgetRegistry } from "../../../client/gadget/contracts.js";
import type { SkillCover } from "./row-view.js";

export function systemGadgetRegistry(views: { composer: ComposerView; skillCover: SkillCover }) {
  const registry = new ClientGadgetRegistry();
  composer(registry, views.composer);
  for (const register of [creations, recent, attention, projects]) register(registry);
  skills(registry, views.skillCover);
  bots(registry);
  return registry;
}
