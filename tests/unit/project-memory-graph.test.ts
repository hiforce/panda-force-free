import { expect, test } from "bun:test";
import type { MemoryEntityKind, MemoryEventStatus } from "../../src/shared/project-memory/graph.js";
import { ProjectMemoryEvidence } from "../../src/server/project-memory/evidence.js";
import { geographicMemoryRanks } from "../../src/server/project-memory/graph/locations.js";
import { projectSemanticGraph } from "../../src/server/project-memory/graph/projection.js";
import { parseGraphEvidence } from "../../src/server/project-memory/graph/proposals.js";
import { graphMemoryRanks } from "../../src/server/project-memory/graph/traversal.js";
import type { HarnessMetadata, HarnessRecord } from "../../src/server/harness/ports.js";
import { groupMemoryEvidence, projectMemories } from "../../src/server/project-memory/projection.js";
import { entryId, evidenceKind, namespace, type MemoryEvidence } from "../../src/server/project-memory/records.js";

const scope = "project";
const author = { kind: "person", label: "I", author: true };
const alice = { kind: "person", label: "Alex", identity: "my daughter Alex" };
const place = { kind: "place", label: "Cedar Cove" };
const mention = (kind: MemoryEntityKind, label: string) => ({ kind, label });

function evidence(
  key: string,
  recordedAt: number,
  quote: string,
  assertions: object[],
  event?: { status: MemoryEventStatus; evidence: string; date?: string },
): MemoryEvidence {
  return {
    key,
    scope,
    value: quote,
    sourceQuote: quote,
    replaces: false,
    conversationId: "conversation-" + recordedAt,
    messageId: "message-" + recordedAt,
    generation: 0,
    id: key + "-" + recordedAt,
    recordedAt,
    graph: parseGraphEvidence({ assertions, event }, quote),
  };
}

test("only literal spans with valid event wording and role endpoints reach the project graph", () => {
  const quote = "I planned to visit Cedar Cove with my daughter Alex on 2026-11-23.";
  const accepted = [{ role: "participant", object: alice, quote }];
  expect(
    parseGraphEvidence(
      { assertions: accepted, event: { status: "planned", evidence: "I planned", date: "2026-11-23" } },
      quote,
    )?.assertions,
  ).toHaveLength(1);
  expect(() => parseGraphEvidence({ assertions: [{ role: "destination", object: alice, quote }] }, quote)).toThrow();
  expect(() =>
    parseGraphEvidence({ assertions: [{ role: "participant", object: { ...alice, label: "Bob" }, quote }] }, quote),
  ).toThrow();
  expect(() =>
    parseGraphEvidence({ assertions: [{ role: "participant", object: alice, quote: "Cedar Cove" }] }, quote),
  ).toThrow();
  expect(() =>
    parseGraphEvidence({ assertions: [], event: { status: "occurred", evidence: "visit Cedar Cove" } }, quote),
  ).toThrow();
  expect(() =>
    parseGraphEvidence(
      { assertions: [], event: { status: "planned", evidence: "I planned", date: "2026-11-24" } },
      quote,
    ),
  ).toThrow();
  const negation = "I did not cancel the visit.";
  expect(() =>
    parseGraphEvidence({ assertions: [], event: { status: "cancelled", evidence: negation } }, negation),
  ).toThrow();
});

test("the same typed graph ranks a qualified relationship, keeps identical names separate and tracks later cancellation", () => {
  const profileText = "I work in radio astronomy.";
  const familyText = "I have a daughter Alex, my daughter Alex enjoys sailing.";
  const planText = "I planned to visit Cedar Cove with my daughter Alex on 2026-11-23.";
  const otherText = "Our lab engineer Alex maintains the compressor.";
  const cancelText = "I cancelled the Cedar Cove visit.";
  const documentText = "The Launch Memo supports the Atlas project.";
  const rows = [
    evidence("profile", 1, profileText, [{ role: "about", object: author, quote: profileText }]),
    evidence("family", 2, familyText, [{ role: "parentOf", subject: author, object: alice, quote: familyText }]),
    evidence(
      "visit",
      3,
      planText,
      [
        { role: "participant", object: alice, quote: planText },
        { role: "destination", object: place, quote: planText },
      ],
      { status: "planned", evidence: "I planned", date: "2026-11-23" },
    ),
    evidence("lab", 4, otherText, [
      {
        role: "maintainer",
        subject: mention("artifact", "compressor"),
        object: { kind: "person", label: "Alex", identity: "lab engineer Alex" },
        quote: otherText,
      },
    ]),
    evidence("visit", 5, cancelText, [], { status: "cancelled", evidence: "I cancelled" }),
    evidence("launch-decision", 6, documentText, [
      {
        role: "supports",
        subject: mention("document", "Launch Memo"),
        object: mention("project", "Atlas project"),
        quote: documentText,
      },
    ]),
  ];
  function graph(bucket: string, cutoff = 6) {
    const groups = groupMemoryEvidence(
      rows.filter(({ recordedAt }) => recordedAt <= cutoff),
      new Map(),
    );
    return projectSemanticGraph(bucket, projectMemories(groups), groups);
  }
  const current = graph("alpha");
  const visitId = entryId("visit", scope);
  expect(current.entries.find(({ id }) => id === visitId)).toMatchObject({
    value: cancelText,
    event: { status: "cancelled", date: "2026-11-23" },
    sources: [
      { conversationId: "conversation-5", messageId: "message-5" },
      { conversationId: "conversation-3", messageId: "message-3" },
    ],
  });
  expect(graph("alpha", 3).entries.find(({ id }) => id === visitId)?.event?.status).toBe("planned");
  expect(current.entries.filter(({ title }) => title === "Alex")).toHaveLength(2);
  expect(graphMemoryRanks(current, "What about Alex?", []).size).toBe(0);
  expect(graphMemoryRanks(current, "What about my daughter Alex?", []).has(visitId)).toBe(true);
  expect(graphMemoryRanks(current, "What about my daughter Alex?", []).has(entryId("lab", scope))).toBe(false);
  expect(graphMemoryRanks(current, "What about Launch Memo?", []).has(entryId("launch-decision", scope))).toBe(true);
  expect(current.links).toContainEqual(
    expect.objectContaining({
      kind: "parentOf",
      quote: familyText,
      source: { conversationId: "conversation-2", messageId: "message-2" },
    }),
  );
  expect(current.links).toContainEqual(
    expect.objectContaining({ kind: "destination", from: visitId, quote: planText }),
  );
  expect(
    graph("beta")
      .entries.filter(({ entity }) => entity)
      .every(({ id }) => !current.lookup.has(id)),
  ).toBe(true);
});

test("historical selection keeps retained evidence while a withdrawn generation is unavailable even at earlier dates", async () => {
  const owner = "owner";
  const project = "archive";
  const before = evidence("visit", 1, "I will visit Cedar Cove.", [], { status: "planned", evidence: "I will" });
  const after = evidence("visit", 2, "I cancelled the visit.", [], { status: "cancelled", evidence: "I cancelled" });
  const persisted: HarnessRecord[] = [before, after].map((item) => ({
    id: item.id,
    kind: evidenceKind,
    owner: namespace(owner, project),
    revision: 0,
    data: JSON.stringify(item),
    updatedAt: item.recordedAt,
  }));
  const generations = new Map([
    [before.conversationId!, 0],
    [after.conversationId!, 0],
  ]);
  const reader = {
    async list(kind: string, bucket?: string) {
      return persisted.filter((row) => row.kind === kind && row.owner === bucket);
    },
    async get() {
      return null;
    },
  };
  const source = new ProjectMemoryEvidence(
    {} as HarnessMetadata,
    async (_owner, _project, id) => generations.get(id) ?? null,
    async () => false,
  );
  const reading = async (projectId: string, at?: number) =>
    projectMemories((await source.read(owner, projectId, reader, { at })).groups);
  expect((await reading(project, 1))[0]?.event?.status).toBe("planned");
  expect((await reading(project))[0]?.event?.status).toBe("cancelled");
  expect(await reading("another")).toEqual([]);
  generations.set(before.conversationId!, 1);
  expect(await reading(project, 1)).toEqual([]);
});

test("geographic recall follows explicit containment from venues through streets and disallows co-mention", () => {
  const quote = "我在银河市云杉路的松针茶室喝了桂花茶。";
  const venue = mention("place", "松针茶室");
  const road = mention("place", "云杉路");
  const city = mention("place", "银河市");
  const assertions = [
    { role: "tookPlaceAt", object: venue, quote },
    { role: "locatedIn", subject: venue, object: road, quote },
    { role: "locatedIn", subject: road, object: city, quote },
  ];
  const rows = [evidence("tea", 1, quote, assertions)];
  const groups = groupMemoryEvidence(rows, new Map());
  const graph = projectSemanticGraph("scope", projectMemories(groups), groups);
  const id = entryId("tea", scope);
  const rank = (query: string, edges = graph.links) =>
    geographicMemoryRanks(graph.entries, edges, graph.lookup, query).get(id) ?? 0;
  expect(rank("松针茶室在哪？")).toBeGreaterThan(rank("云杉路的哪家店？"));
  expect(rank("云杉的哪家店？")).toBeGreaterThan(0);
  expect(rank("银河市有什么？")).toBeGreaterThan(0);
  expect(rank("讨论云杉树")).toBe(0);
  expect(
    rank(
      "银河市有什么？",
      graph.links.filter(({ kind }) => kind !== "locatedIn"),
    ),
  ).toBe(0);
  expect(() =>
    parseGraphEvidence(
      { assertions: [{ role: "locatedIn", subject: mention("organization", "松针茶室"), object: road, quote }] },
      quote,
    ),
  ).toThrow();
  expect(() =>
    parseGraphEvidence({ assertions: [{ role: "tookPlaceAt", object: venue, quote: "云杉路" }] }, quote),
  ).toThrow();
});
