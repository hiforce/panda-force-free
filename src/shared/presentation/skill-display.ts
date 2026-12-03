import type { InstalledSkillPack } from "../skills/registry.js";
import type { SkillDefinition } from "../skills/contracts.js";

type SkillDisplayCatalogs = Record<"zh-HK" | "zh-TW", Readonly<Record<string, string>>>;
function trustedEssentials(pack: Pick<InstalledSkillPack, "id" | "version" | "origin">) {
  return (
    pack.id === "panda-force.essentials" &&
    pack.version === "1.0.0" &&
    pack.origin.kind === "builtin" &&
    pack.origin.id === pack.id
  );
}

/** Regional display metadata never changes installed bundles, digests or task instructions. */
export function skillDisplayDefinition(
  pack: InstalledSkillPack,
  skill: SkillDefinition,
  regional: SkillDisplayCatalogs,
): SkillDefinition {
  const prefix = skill.id.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
  if (!trustedEssentials(pack) || !regional["zh-HK"][prefix + "Name"]) return skill;
  const labels = (original: Readonly<Record<string, string>>, key: string) => ({
    ...Object.fromEntries(Object.entries(regional).map(([locale, messages]) => [locale, messages[key]!])),
    ...original,
  });
  return {
    ...skill,
    name: labels(skill.name, prefix + "Name"),
    description: labels(skill.description, prefix + "Description"),
    readme: {
      ...Object.fromEntries(
        Object.entries(regional).map(([locale, messages]) => [
          locale,
          messages[prefix + "Description"] +
            "\n\n" +
            messages.deliverable +
            "\n\n" +
            messages.exampleLabel +
            ": " +
            messages[prefix + "Example"],
        ]),
      ),
      ...skill.readme,
    },
    parameters: skill.parameters.map((parameter) => ({
      ...parameter,
      ...(["audience", "depth"].includes(parameter.id) ? { label: labels(parameter.label, parameter.id) } : {}),
      ...(parameter.type === "choice" && parameter.id === "depth"
        ? {
            options: parameter.options.map((option) => ({ ...option, label: labels(option.label, option.value) })),
          }
        : {}),
    })),
  };
}

export function skillDisplayPackName(pack: InstalledSkillPack, regional: SkillDisplayCatalogs) {
  return trustedEssentials(pack)
    ? {
        "zh-HK": regional["zh-HK"].packageName!,
        "zh-TW": regional["zh-TW"].packageName!,
        ...pack.manifest.name,
      }
    : pack.manifest.name;
}
