import { expect, test } from "bun:test";
import { createCreationBridge } from "../../src/client/composition/creation-bridge.js";
import type { ComposerDraft } from "../../src/client/contracts/repositories.js";
import type { CreationSkillSelection } from "../../src/shared/creation/contracts.js";

test("creation draft migration preserves attachments and restores only the supplied session scope", () => {
  const attachment = { id: "original", name: "original.txt", kind: "file", status: "ready" };
  const selection: CreationSkillSelection = {
    packageId: "example",
    version: "1",
    digest: "example-digest",
    id: "summarize",
    parameters: {},
  };
  let draft: ComposerDraft = { text: "Existing writing", attachments: [attachment], mentions: [] };
  const events: string[] = [];
  const bridge = createCreationBridge({
    cwd: () => "/work",
    composer: {
      getComposerDraft: () => draft,
      setComposerDraft: (scope, value) => {
        events.push(scope);
        draft = value;
      },
      restoreComposerDraft: () => events.push("restore"),
      focusComposerInput() {},
      saveComposerDraft() {},
      acceptCreationSubmission() {},
      selectComposerSkill() {},
      readComposerSkills: () => [],
    },
    controls() {
      throw new Error("Unexpected model control read");
    },
    openGoal() {},
    clear() {},
    render() {},
    viewport: {
      preserveReadingPosition: (render) => render(),
      resetAutoScroll: () => events.push("scroll"),
      setConversationMode: (mode) => events.push(mode),
    },
    requestProjection: (target) => events.push(target),
  });
  const key = "creation:personal:new";
  bridge.seedDraft(key, "Legacy writing", [selection], true);
  expect(events).toEqual([key, "restore"]);
  expect(draft).toEqual({
    text: "Existing writing",
    attachments: [attachment],
    mentions: [],
    skills: [selection],
    creationSkillsVersion: 1,
  });
  bridge.seedDraft(key, "Repeated legacy draft", [], true);
  expect(events).toHaveLength(2);
  bridge.reset(true);
  bridge.changed();
  expect(events.slice(2)).toEqual([
    "discovery",
    "scroll",
    "sessionWorkspace",
    "goals",
    "composerSubmit",
    "composerPlaceholder",
  ]);
});
