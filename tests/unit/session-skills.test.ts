import { test, expect, spyOn } from "bun:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createRouter } from "../../src/server/http/router.js";
import { conversationSkillRoutes } from "../../src/server/skills/integration/conversation-routes.js";
import type { SkillCatalog } from "../../src/server/skills/catalog/service.js";
import { prepareSessionSkillInput } from "../../src/client/composer/session-skills-api.js";
import type { Translate } from "../../src/shared/i18n/messages.js";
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

test("unselected skills leave plain text, files and image-only input unchanged", async () => {
  const t = ((id: string) => id) as Translate;
  const inputs = [
    buildComposerInput("Continue reviewing the report.", []),
    buildComposerInput("Read the file.", [
      { id: "a", name: "a.txt", kind: "file", status: "ready", path: "/workspace/a.txt" },
    ]),
    buildComposerInput("", [
      { id: "i", name: "image.png", kind: "image", status: "ready", path: "/workspace/image.png" },
    ]),
  ];
  for (const input of inputs) {
    const prepared = await prepareSessionSkillInput(input, [], "conversation", t);
    expect(prepared).toEqual(input);
    expect(prepared).not.toBe(input);
    expect(prepared.some((part) => part.text?.includes("<panda_session_skills>"))).toBe(false);
  }
});

test("only selected messages request frozen guidance; later unselected messages remain plain", async () => {
  const t = ((id: string) => id) as Translate;
  const selection = {
    packageId: "writing.example",
    version: "1.0.0",
    digest: "a".repeat(64),
    id: "polish",
    parameters: {},
  };
  const context = sessionSkillContext([{ selection, name: { en: "Polish" } }], "Only this message.");
  const request = spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ context }));
  try {
    const input = buildComposerInput("Polish this document.", []);
    const selected = await prepareSessionSkillInput(input, [selection], "conversation", t);
    expect(selected).toEqual([...input, { type: "text", text: context }]);
    expect(sessionSkillsFromInput(selected)).toEqual([{ selection, name: { en: "Polish" } }]);
    const later = buildComposerInput("Continue without that skill.", []);
    expect(await prepareSessionSkillInput(later, [], "conversation", t)).toEqual(later);
    expect(request).toHaveBeenCalledTimes(1);
  } finally {
    request.mockRestore();
  }
});

test("captured skill guidance explicitly expires when a subsequent message has no selection", async () => {
  const selection = {
    packageId: "writing.example",
    version: "1.0.0",
    digest: "a".repeat(64),
    id: "polish",
    parameters: {},
  };
  const catalog = {
    capture: async () => ({
      id: "capture",
      composition: {
        skills: [
          { ...selection, qualifiedId: "writing.example/polish", instructions: "Polish the selected document." },
        ],
      },
    }),
    detail: async () => ({ package: undefined }),
  } as unknown as SkillCatalog;
  const dispatch = createRouter(conversationSkillRoutes(catalog, () => "owner"));
  const server = createServer((req, res) => void dispatch({ req, res, url: new URL(req.url ?? "/", "http://local") }));
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const response = await fetch(base + "/api/conversation-skills/capture", {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: JSON.stringify({
        id: crypto.randomUUID(),
        scope: "conversation",
        input: "Polish.",
        selections: [selection],
      }),
    });
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.context).toContain("This guidance expires with this user message.");
    expect(payload.context).toContain("if it has no skill selection envelope, no skill is selected.");
    expect(payload.context).toContain("Polish the selected document.");
    expect(sessionSkillsFromInput([{ type: "text", text: payload.context }])[0]?.selection).toEqual(selection);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
