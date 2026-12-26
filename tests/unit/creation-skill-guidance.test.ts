import { expect, test } from "bun:test";
import { creationSkillPolicy, creationSkillText } from "../../src/server/creation/integration/skill-guidance.js";
import { builtinEssentialsPack } from "../../src/server/skills/builtin/essentials.js";

test("visual guides follow the current output without changing captured guidance or user packages", async () => {
  const pack = await builtinEssentialsPack();
  const guides = pack.manifest.skills.filter((s) => s.category === "video" || s.category === "image");
  expect(guides).toHaveLength(4);
  for (const spec of guides) {
    const skill = Object.freeze({
      id: spec.id,
      packageId: pack.manifest.id,
      version: pack.manifest.version,
      digest: pack.digest,
      qualifiedId: pack.manifest.id + "/" + spec.id,
      role: spec.role,
      instructions: pack.text(spec.instructions),
      parameters: { audience: "Students" },
    });
    for (const outputType of ["image", "video", "auto"] as const) {
      const current = creationSkillText({ outputType }, skill);
      expect(current).not.toContain("Produce an editable document");
      expect(current).not.toContain("Deliver a storyboard document");
      expect(current).toContain("audience");
      expect(creationSkillText({ outputType }, { ...skill, packageId: "uploaded" })).toBe(skill.instructions);
      expect(creationSkillText({ outputType }, { ...skill, instructions: "Custom instructions" })).toBe(
        "Custom instructions",
      );
    }
    for (const outputType of [undefined, "document", "web", "slides"] as const) {
      expect(creationSkillText({ outputType }, skill)).toBe(pack.text(spec.instructions));
    }
  }
});

test("video handoff follows the configured executor, and document plans do not start a render", () => {
  const external = creationSkillPolicy({
    outputType: "video",
    media: {
      kind: "video",
      source: "executor",
      executorId: "fixture",
      model: "model",
      preset: "fixture",
      presetVersion: 1,
      revision: 1,
    },
  });
  expect(external).toContain("panda_videos_generate");
  expect(external).not.toContain("panda_videos_render");
  expect(creationSkillPolicy({ outputType: "video" })).toContain("panda_videos_render");
  expect(creationSkillPolicy({ outputType: "document" })).toContain("Do not initiate media generation");
  expect(creationSkillPolicy({})).toBe("");
});
