import { expect, test } from "bun:test";
import { applicationVisibleEvents } from "../../src/shared/engine/application-visible-events.js";
import type { ApplicationVisibleEvent } from "../../src/shared/engine/application-tools.js";
import { creationDialogue } from "../../src/server/creation/runtime/dialogue.js";
import { CreationRunSteering } from "../../src/server/creation/runtime/steering.js";
import type { CreationMessagePayload, CreationMessageRecord } from "../../src/server/creation/messages/contracts.js";
import type { CreationLease } from "../../src/server/creation/contracts.js";
import { creationDraftAfterAcknowledgement } from "../../src/client/creation/submitted-draft.js";

test("delivery accepts optional bounded explanatory text without recording it as a conversational answer", async () => {
  for (const text of [undefined, "", "I will prepare the requested document.\nNext I will save it."]) {
    let stopped = false;
    const dialogue = creationDialogue(true, () => {
      stopped = true;
    });
    const ask = async () => {
      throw new Error("Unexpected clarification");
    };
    const receipt = () => ({ ready: true });
    expect(dialogue.blockedDelivery()?.success).toBe(false);
    for (const invalid of [
      { action: "deliver", text: null },
      { action: "deliver", text: "a".repeat(6001) },
    ]) {
      const result = await dialogue.call(invalid, ask, receipt);
      expect(JSON.parse(result.text)).toMatchObject({ error: "invalidInput", retryable: true });
      expect(dialogue.delivering()).toBe(false);
    }
    const selected = await dialogue.call({ action: "deliver", ...(text === undefined ? {} : { text }) }, ask, receipt);
    expect(selected.success).toBe(true);
    expect(dialogue.delivering()).toBe(true);
    expect(dialogue.blockedDelivery()).toBeUndefined();
    expect(dialogue.answer()).toBeUndefined();
    expect(stopped).toBe(false);
  }
});

test("an acknowledgement preserves new text, new uploads and changed skill choices", () => {
  const draft = {
    text: "A newer draft",
    mentions: [],
    attachments: [
      { id: "old", materialId: "sent", name: "sent.txt", kind: "file" as const, status: "ready" as const },
      { id: "new", materialId: "next", name: "next.txt", kind: "file" as const, status: "ready" as const },
    ],
    skills: [
      { packageId: "example", version: "1.0", digest: "original", id: "used", parameters: {} },
      { packageId: "example", version: "1.0", digest: "original", id: "changed", parameters: { detail: "new" } },
    ],
  };
  const next = creationDraftAfterAcknowledgement(
    draft,
    "Submitted text",
    ["sent"],
    [draft.skills[0]!, { ...draft.skills[1]!, parameters: { detail: "old" } }],
  );
  expect(next.text).toBe("A newer draft");
  expect(next.attachments.map((file) => file.id)).toEqual(["new"]);
  expect(next.skills).toEqual([draft.skills[1]!]);
  expect(draft.attachments).toHaveLength(2);
  expect(
    creationDraftAfterAcknowledgement({ ...draft, text: " Submitted text " }, "Submitted text", ["sent"]).text,
  ).toBe("");
});

test("public events accumulate one message and expose numeric usage without transport or reasoning data", () => {
  const events: ApplicationVisibleEvent[] = [];
  const receive = applicationVisibleEvents((event) => events.push(event));
  receive("item/agentMessage/delta", { itemId: "a", delta: "Hello" });
  receive("item/agentMessage/delta", { itemId: "a", delta: " world" });
  receive("item/reasoning/summaryTextDelta", { itemId: "secret", delta: "Private reasoning" });
  receive("item/completed", { item: { id: "cmd", type: "commandExecution", arguments: "private path" } });
  receive("thread/tokenUsage/updated", {
    tokenUsage: {
      total: { totalTokens: 42, secret: "private" },
      last: { inputTokens: -1 },
      modelContextWindow: 1000,
      transport: { token: "private" },
    },
  });
  expect(events).toHaveLength(3);
  expect(events[1]).toEqual({ kind: "message", id: "a", text: "Hello world", complete: false });
  expect(JSON.stringify(events)).not.toContain("private");
  expect(JSON.stringify(events)).not.toContain("reasoning");
  receive("item/completed", {
    item: { id: "a", type: "agentMessage", text: "Complete reply", phase: "final_answer", secret: "private" },
  });
  expect(events.at(-1)).toEqual({
    kind: "message",
    id: "a",
    text: "Complete reply",
    complete: true,
    phase: "final_answer",
  });
});

test("guidance-only snapshots require an explicit decoder mode while document workflows stay strict", async () => {
  const { decodeSkillComposition } = await import("../../src/shared/skills/capture-codec.js");
  const selection = {
    packageId: "example.guidance",
    version: "1.0.0",
    digest: "a".repeat(64),
    id: "template",
    qualifiedId: "example.guidance/template",
    role: "template",
    instructions: "Organize the supplied content.",
    parameters: {},
  };
  const composition = { schema: 1, outputType: "document", skills: [selection], capabilities: [], constraints: {} };
  expect(() => decodeSkillComposition(composition)).toThrow("workflowRequired");
  expect(decodeSkillComposition(composition, { workflowRequired: false }).skills[0]!.role).toBe("template");
  expect(() =>
    decodeSkillComposition(
      {
        ...composition,
        skills: [
          { ...selection, role: "workflow" },
          { ...selection, id: "other", qualifiedId: "example.guidance/other", role: "workflow" },
        ],
      },
      { workflowRequired: false },
    ),
  ).toThrow("workflowRequired");
});

test("steering schedules the goal first and drains a claimed message only after the native acknowledgement", async () => {
  const lease: CreationLease = { owner: "owner", taskId: "creation", generation: 1, token: "lease" };
  const record: CreationMessageRecord = {
    ...lease,
    id: "update",
    requestDigest: "request",
    payloadDigest: "payload",
    dispatchGeneration: lease.generation,
    state: "dispatching",
    createdAt: 0,
    updatedAt: 0,
  };
  const payload: CreationMessagePayload = {
    ...lease,
    id: record.id,
    schema: 1,
    requestDigest: record.requestDigest,
    prompt: "New requirements",
    profile: { id: "profile", engineId: "codex", runtimeId: "runtime" },
    skills: null,
    materials: [],
  };
  const acknowledged = Promise.withResolvers<void>();
  const steps: string[] = [];
  const steering = new CreationRunSteering(
    lease,
    new AbortController().signal,
    {
      claim: (owner) => {
        expect(owner).toEqual(lease);
        steps.push("claim");
        return record;
      },
      read: async () => payload,
      settle: (owner, id, status) => {
        expect(owner).toEqual(lease);
        expect(id).toBe(record.id);
        steps.push(status);
      },
    },
    { read: () => ({ at: 2, goal: null }) },
    (error) => {
      throw error;
    },
  );
  try {
    const running = steering.start(
      {
        steer: (prompt) => {
          if (prompt.startsWith("The creation goal changed")) {
            steps.push("goal");
            return Promise.resolve();
          }
          expect(prompt).toContain(payload.prompt);
          steps.push("queued");
          return acknowledged.promise;
        },
      },
      1,
    )!;
    await running.poll();
    await steering.drain();
    expect(steps).toEqual(["goal"]);
    await Promise.all([running.poll(), running.poll()]);
    expect(steps).toEqual(["goal", "claim", "queued"]);

    steering.stop();
    const drained = steering.drain().then(() => steps.push("drained"));
    await running.poll();
    expect(steps).toEqual(["goal", "claim", "queued"]);
    acknowledged.resolve();
    await drained;
    await running.poll();
    expect(steps).toEqual(["goal", "claim", "queued", "delivered", "drained"]);
  } finally {
    steering.stop();
    acknowledged.resolve();
  }
});
