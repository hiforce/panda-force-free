import { expect, test } from "bun:test";
import type {
  HarnessConversationSnapshot,
  HarnessHistoryEvent,
  HarnessMessage,
  HarnessRun,
} from "../../src/shared/harness/contracts.js";
import { harnessPresentation } from "../../src/shared/harness/presentation.js";
import { projectHarnessHistory } from "../../src/server/harness/conversation-read.js";
import { handoffContext } from "../../src/server/harness/context.js";
import { recordHarnessProgress } from "../../src/server/harness/progress-history.js";
import { readAttachmentReceipt } from "../../src/client/composer/attachments.js";
import { supportsImageInput } from "../../src/shared/harness/capabilities.js";
import { creationAttachments } from "../../src/server/creation/requests.js";

const materials = [
  { id: "p", name: "照片.png", kind: "image", bytes: 42, mimeType: "image/png", url: "/photo" },
  { id: "n", name: "notes.pdf", kind: "file", bytes: 92, mimeType: "application/octet-stream", url: "/notes" },
] satisfies HarnessMessage["attachments"];
const user: HarnessMessage = {
  id: "user",
  seq: 1,
  role: "user",
  text: "",
  attachments: materials,
  status: "complete",
  runId: "run",
  runtimeId: "r",
  model: null,
  createdAt: 1000,
};
const answer: HarnessMessage = { ...user, id: "answer", seq: 2, role: "assistant", attachments: [], status: "running" };
const events: HarnessHistoryEvent[] = [
  { type: "message", seq: 1, message: user },
  { type: "message", seq: 2, message: answer },
  { type: "text", seq: 3, messageId: "answer", text: "first" },
  { type: "message", seq: 4, message: { ...user, id: "more", seq: 4, text: "more", steered: true, attachments: [] } },
  { type: "text", seq: 5, messageId: "answer", replyPart: "p2", text: "second" },
  {
    type: "message",
    seq: 6,
    message: { ...answer, role: "tool", seq: 6, id: "reading", activity: { kind: "tool", name: "read" } },
  },
  { type: "text", seq: 7, messageId: "answer", replyPart: "p3", text: "final" },
  { type: "text", seq: 8, messageId: "answer", replyPart: "p3", text: "!" },
  { type: "status", seq: 9, messageId: "answer", status: "complete" },
];
const snapshot: HarnessConversationSnapshot = {
  conversation: {
    id: "c",
    projectId: null,
    cwd: "/sample",
    title: "",
    runtimeId: "r",
    revision: 1,
    lastSeq: 9,
    activeRunId: null,
    createdAt: 1000,
    updatedAt: 4000,
    archivedAt: null,
  },
  messages: [],
  run: {
    id: "run",
    runtimeId: "r",
    model: null,
    effort: null,
    thinking: false,
    createdAt: 2000,
    updatedAt: 4000,
    status: "complete",
  },
  runtime: null,
  cursor: "1",
  history: { beforeBytes: 0, hasEarlier: false },
};

test("a mixed upload, steering and all public reply parts survive UI replay while handoff carries the last answer", () => {
  const before = structuredClone(events);
  const messages = projectHarnessHistory(events);
  const [turn] = harnessPresentation({ ...snapshot, messages }).turns;
  expect(turn).toMatchObject({ status: "completed", startedAt: 2, completedAt: 4 });
  expect(turn!.items.map(({ id, type, historyOrder }) => [id, type, historyOrder])).toEqual([
    ["user", "userMessage", 1],
    ["run:thinking", "reasoning", 2],
    ["answer:initial", "agentMessage", 3],
    ["more", "userMessage", 4],
    ["p2", "agentMessage", 5],
    ["reading", "mcpToolCall", 6],
    ["p3", "agentMessage", 7],
  ]);
  expect(turn!.items[0]!.content).toEqual([
    { type: "text", text: "" },
    { type: "image", url: "/photo", name: "照片.png" },
    { type: "text", text: 'Attached file: "notes.pdf"\n/notes' },
  ]);
  expect(turn!.items[3]!.steer).toBe(true);
  expect(turn!.items[5]!.status).toBe("interrupted");
  expect(turn!.items[6]).toMatchObject({ phase: "final_answer", text: "final!" });
  const handoff = handoffContext(events, { afterSeq: 0, exclude: [], earlierHistoryOmitted: false });
  expect(handoff.messages.filter((m) => m.role === "assistant").map((m) => m.content)).toEqual(["final!"]);
  expect(events).toEqual(before);
});

test("clipped tool status never completes the active turn and a full orphan fails closed", () => {
  const fragment: HarnessHistoryEvent[] = [
    { type: "status", messageId: "t", seq: 8, status: "complete", runId: "run", messageRole: "tool" },
  ];
  expect(() => projectHarnessHistory(fragment)).toThrow("historyCorrupt");
  const messages = projectHarnessHistory(fragment, true);
  expect(messages[0]?.role).toBe("tool");
  const view = harnessPresentation({
    ...snapshot,
    messages,
    run: { ...snapshot.run!, status: "running", thinking: true },
  });
  expect(view.turns[0]).toMatchObject({ status: "inProgress", startedAt: 2 });
  expect(view.turns[0]!.items.at(-1)).toMatchObject({ id: "run:thinking", status: "inProgress" });
});

test("progress uses bounded Unicode, ignores repeated final output and stays terminal", () => {
  const run = { id: "run", runtimeId: "r", model: null } as HarnessRun;
  const activity = { kind: "tool", name: "read" } as const;
  const step = { type: "progress", activity, id: "internal", status: "running" } as const;
  const first = recordHarnessProgress(run, { ...step, delta: "a".repeat(65535) + "🌸" }, undefined, 2, 1000)!;
  expect(first.entry.textBytes).toBe(65535);
  const end = recordHarnessProgress(
    run,
    { ...step, status: "complete", finalText: "duplicate" },
    first.entry,
    3,
    2000,
  )!;
  expect(end.events).toEqual([{ type: "status", seq: 4, activity, messageId: first.entry.id, status: "complete" }]);
  expect(recordHarnessProgress(run, step, end.entry, 4, 3000)).toBeUndefined();
});

test("upload locations and model capability intersections cannot substitute for authorization", async () => {
  const receipt = { ...materials[0], status: "ready" };
  await expect(readAttachmentReceipt(Response.json({ attachment: receipt }), true)).rejects.toThrow();
  expect((await readAttachmentReceipt(Response.json({ attachment: receipt }), false)).name).toBe("照片.png");
  const refs = Array.from({ length: 11 }, () => ({ materialId: crypto.randomUUID() }));
  expect(creationAttachments(refs.slice(1))).toHaveLength(10);
  expect(() => creationAttachments(refs)).toThrow();
  expect(() => creationAttachments([refs[0], refs[0]])).toThrow();
  expect(supportsImageInput({ imageInput: true }, { imageInput: false })).toBe(false);
  expect(supportsImageInput({ imageInput: false }, { imageInput: true })).toBe(false);
});

import {
  attachmentMetadata,
  imageBudgetInputs,
  isComposerBatch,
  materialTextPage,
  orderedPromptParts,
  recentMaterials,
  supportsAttachments,
  uploadSizeIssue,
} from "../../src/ai-core/index.js";
import { storedHarnessAttachment, validHarnessAttachments } from "../../src/shared/harness/attachments.js";

test("the composer, harness and the selected model enforce their own attachment limits", () => {
  expect(uploadSizeIssue(0)).toBe("empty");
  expect(uploadSizeIssue(25 * 1024 * 1024)).toBeNull();
  expect(uploadSizeIssue(25 * 1024 * 1024 + 1)).toBe("tooLarge");
  expect(isComposerBatch(Array(11).fill("a"))).toBe(false);
  expect(validHarnessAttachments(Array(20).fill("a".repeat(512)))).toBe(true);
  expect(validHarnessAttachments(Array(21).fill("a"))).toBe(false);
  expect(validHarnessAttachments(["a".repeat(513)])).toBe(false);
  expect(supportsAttachments({ imageInput: true, fileInput: false }, materials)).toBe(false);
  expect(supportsAttachments({ imageInput: false, fileInput: true }, materials)).toBe(false);
  expect(supportsAttachments(undefined, [])).toBe(true);
  expect(imageBudgetInputs(materials)).toEqual([{ bytes: 42 }]);
  expect(
    orderedPromptParts({ text: "question", attachments: materials, visualEvidence: ["v1", "v2"] }).map((p) => p.type),
  ).toEqual(["text", "image", "file", "evidence", "evidence"]);
});

test("private staging data never enters metadata and file page offsets preserve Unicode", () => {
  const file = { ...materials[0]!, path: "/private", token: "test", checksum: "hash" };
  expect(attachmentMetadata(file)).toEqual({
    id: "p",
    kind: "image",
    name: "照片.png",
    bytes: 42,
    mimeType: "image/png",
  });
  expect(storedHarnessAttachment(file)).toEqual({ ...materials[0], checksum: "hash" });
  expect([...recentMaterials([{ materials: [materials[0]!] }, { materials: [materials[1]!] }], 1).keys()]).toEqual([
    "n",
  ]);
  const text = "a".repeat(3999) + "🌸x";
  const page = materialTextPage(text, 0)!;
  expect(page.nextOffset).toBe(3999);
  expect(materialTextPage(text, page.nextOffset!)?.content).toBe("🌸x");
  expect(materialTextPage(text, -1)).toBeNull();
  expect(materialTextPage(text, text.length + 1)).toBeNull();
});

import { acpPrompt } from "../../src/server/harness/adapters/acp.js";
import type { HarnessCapabilities } from "../../src/shared/harness/contracts.js";
test("material pages reject split offsets and the ACP encoder never reclassifies unsupported images as files", async () => {
  expect(materialTextPage("🌸", 1)).toBeNull();
  const capabilities: HarnessCapabilities = {
    text: true,
    imageInput: false,
    fileInput: true,
    tools: false,
    permissions: false,
    load: false,
    models: false,
    imageGeneration: "unknown",
  };
  const attachment = { ...materials[0]!, path: "/private/p.png" };
  await expect(acpPrompt({ text: "", attachments: [attachment] }, capabilities)).rejects.toMatchObject({
    code: "capabilityUnavailable",
    status: 409,
  });
  const file = { ...materials[1]!, path: "/private/notes.pdf" };
  const parts = await acpPrompt({ text: "", attachments: [file] }, capabilities);
  expect(parts.map((part) => part.type)).toEqual(["text", "resource_link"]);
});

test("progress retention is a prefix even when the next character cannot fit", () => {
  const run = { id: "run", runtimeId: "r", model: null } as HarnessRun;
  const event = { type: "progress", activity: { kind: "tool", name: "read" }, id: "step", status: "running" } as const;
  const first = recordHarnessProgress(run, { ...event, delta: "a".repeat(65535) }, undefined, 0, 1)!;
  const blocked = recordHarnessProgress(run, { ...event, delta: "你好" }, first.entry, 1, 2)!;
  expect(blocked).toMatchObject({ events: [], lastSeq: 1, entry: { truncated: true, textBytes: 65535 } });
  expect(recordHarnessProgress(run, { ...event, delta: "!" }, blocked.entry, 1, 3)).toBeUndefined();
  const end = recordHarnessProgress(run, { ...event, delta: "!", status: "complete" }, blocked.entry, 1, 4)!;
  expect(end.events).toEqual([
    { type: "status", messageId: first.entry.id, status: "complete", seq: 2, activity: event.activity },
  ]);
  const partial = recordHarnessProgress(run, { ...event, delta: "文".repeat(21845) + "🎉" }, undefined, 0, 5)!;
  expect(partial.entry).toMatchObject({ truncated: true, textBytes: 65535 });
  expect(recordHarnessProgress(run, { ...event, delta: "?" }, partial.entry, 1, 6)).toBeUndefined();
  const exact = recordHarnessProgress(run, { ...event, delta: "!" }, first.entry, 1, 7)!;
  expect(exact.entry.textBytes).toBe(65536);
  expect(exact.events).toHaveLength(1);
});

test("material metadata always comes from the newest occurrence across limits", () => {
  const items = ["old", "new"].map((name) => ({ materials: [{ id: "one", name, kind: "file" as const }] }));
  for (const n of [1, 2, 30]) expect(recentMaterials(items, n).get("one")?.name).toBe("new");
});
