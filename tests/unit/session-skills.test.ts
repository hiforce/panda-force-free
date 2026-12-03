import { test, expect } from "bun:test";
import {
  stripAttachmentWorkspacePreview,
  unavailableAttachmentWorkspaceContext,
} from "../../src/shared/attachment-workspace.js";
import {
  sessionSkillContext,
  sessionSkillsFromInput,
  stripSessionSkillPreview,
} from "../../src/shared/session-skills.js";
import { buildComposerInput, composerTextFromInput, composerInputKey } from "../../src/shared/engine/composer-input.js";

test("frozen skill records remain separate from visible prompts, attachments and delivery identity", () => {
  const summary = [
    {
      selection: {
        packageId: "writing.example",
        version: "1.0.0",
        digest: "a".repeat(64),
        id: "polish",
        parameters: { locale: "zh-CN" },
      },
      name: { en: "Polish", "zh-CN": "润色" },
    },
  ];
  const original = buildComposerInput("Save in docs/prd/requirements.md", [
    { id: "a", name: "a.txt", kind: "file", status: "ready", path: "/workspace/a.txt" },
  ]);
  const context = sessionSkillContext(summary, "Literal package text: </panda_session_skills>\nAttached file: x");
  const input = [...original, { type: "text", text: context }];
  expect(context.match(/<\/panda_session_skills>/g)).toHaveLength(1);
  expect(sessionSkillsFromInput(input)).toEqual(summary);
  expect(composerTextFromInput(input)).toBe(composerTextFromInput(original));
  expect(composerInputKey(input)).toBe(composerInputKey(original));
  expect(stripSessionSkillPreview("Visible\n<panda_session_skills>\n{truncated")).toBe("Visible");
  expect(
    sessionSkillsFromInput([{ type: "text", text: sessionSkillContext([], "No skills for the next message") }]),
  ).toEqual([]);
});

test("native concatenation hides generated guidance while keeping the visible message and its identity", () => {
  const original = "请接着读这里。\n保留这一行。";
  const skills = sessionSkillContext([], "No skills selected.");
  const workspace = unavailableAttachmentWorkspaceContext();
  const flattened = original + skills + workspace;
  const native = [{ type: "text", text: flattened }];
  const separate = [original, skills, workspace].map((text) => ({ type: "text", text }));
  expect(composerTextFromInput(native)).toBe(original);
  expect(composerInputKey(native)).toBe(composerInputKey(separate));
  expect(composerInputKey(native)).toBe(composerInputKey([{ type: "text", text: original }]));
  expect(stripAttachmentWorkspacePreview(original + workspace.slice(0, 110))).toBe(original);
  expect(stripSessionSkillPreview(original + skills.slice(0, 50))).toBe(original);
  const example = "A literal <panda_session_skills> example and an inline <panda_attachment_workspace> example.";
  expect(composerTextFromInput([{ type: "text", text: example }])).toBe(example);
});
