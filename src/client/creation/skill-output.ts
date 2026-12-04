import {
  CREATION_OUTPUT_TYPES,
  type CreationOutputType,
  type CreationSkillSelection,
} from "../../shared/creation/contracts.js";
import type { SkillDefinition } from "../../shared/skills/contracts.js";
import { creationApi } from "./api.js";

function outputFor(skill: SkillDefinition): CreationOutputType | undefined {
  // A media workflow may supply planning instructions while the application produces the final asset.
  return (
    CREATION_OUTPUT_TYPES.find((type) => type === skill.category) ??
    (skill.outputTypes.length === 1 ? skill.outputTypes[0] : undefined)
  );
}

export class CreationSkillOutput {
  private current?: { key: string; result: Promise<CreationOutputType | undefined> };
  output?: CreationOutputType;

  constructor(private readonly changed: () => void) {}

  read(selections: readonly CreationSkillSelection[]) {
    const key = JSON.stringify(
      selections.map(({ packageId, version, digest, id }) => [packageId, version, digest, id]),
    );
    if (this.current?.key === key) return this.current.result;
    this.output = undefined;
    const packs = new Map<string, ReturnType<typeof creationApi.skill>>();
    const pending = selections.map(({ packageId, version, digest, id }) => {
      const identity = JSON.stringify([packageId, version, digest]);
      let pack = packs.get(identity);
      if (!pack) {
        pack = creationApi.skill(packageId, version);
        packs.set(identity, pack);
      }
      return pack.then(({ package: installed }) =>
        installed.digest === digest ? installed.manifest.skills.find((skill) => skill.id === id) : undefined,
      );
    });
    const result = Promise.allSettled(pending).then((entries) => {
      const skills = entries.flatMap((entry) => (entry.status === "fulfilled" && entry.value ? [entry.value] : []));
      const primary =
        skills.findLast((skill) => skill.role === "workflow") ??
        skills.findLast((skill) => skill.role === "template") ??
        skills.at(-1);
      const output = primary && outputFor(primary);
      if (this.current?.result === result) {
        this.output = output;
        this.changed();
      }
      return output;
    });
    this.current = { key, result };
    return result;
  }

  reset() {
    this.current = undefined;
    this.output = undefined;
  }
}
