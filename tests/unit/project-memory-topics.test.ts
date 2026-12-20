import { expect, test } from "bun:test";
import type { MemoryEntry } from "../../src/shared/project-memory/contracts.js";
import { memoryTopicPage } from "../../src/server/project-memory/topics.js";
import { organizationCandidates } from "../../src/server/project-memory/association.js";
import { topicRanks } from "../../src/server/project-memory/handbook.js";

function fact(i: number, path: string[] = ["Cloud", "Node", String(i)]): MemoryEntry {
  const key = String(i);
  return {
    id: key,
    key,
    value: "value " + i,
    version: key,
    scope: "project",
    state: "active",
    recordedAt: i,
    sources: [{ messageId: key, conversationId: "fixture" }],
    annotations: { path, keywords: [], aliases: ["alias-" + i], importance: 1, kind: "fact" },
  };
}
test("topics preserve sources, mixed pagination and singletons without reviving unavailable records", () => {
  const records = Array.from({ length: 34 }, (_, i) => fact(i, ["Cloud", i < 8 ? "Node" : String(i)]));
  const root = memoryTopicPage([
    ...records,
    fact(40, []),
    { ...fact(45), state: "withdrawn" },
    { ...fact(46), team: true },
  ]);
  expect(root.total).toBe(35);
  expect(root.topics.map((t) => t.count)).toEqual([34, 1]);
  const branch = root.topics[0]!.id;
  const page = memoryTopicPage(records, branch);
  expect(page.entries.length).toBe(15);
  const next = memoryTopicPage(records, branch, "", page.next!);
  expect(next.previous).toBe(0);
  expect(next.next).toBeNull();
  const sub = memoryTopicPage(records, page.topics[0]!.id);
  expect(new Set([...page.entries, ...next.entries, ...sub.entries].map((x) => x.id)).size).toBe(34);
  expect(memoryTopicPage(records, branch, "ALIAS-31").entries).toEqual([records[31]!]);
  expect(memoryTopicPage([], branch).total).toBe(0);
  expect(memoryTopicPage(records, "f".repeat(64)).total).toBe(0);
});
test("a crowded category cannot outrank a precise branch or spread to another scope", () => {
  const rows = Array.from({ length: 100 }, (_, i) => fact(i));
  const seed = rows[0]!;
  const ranks = new Map([[seed.id, 1]]);
  topicRanks([...rows, fact(105, ["Cloud", "Node", "0"]), { ...fact(106), scope: "user" }], ranks);
  expect(ranks.get("105")).toBe(0.65);
  expect(ranks.get("1")!).toBeLessThan(0.3);
  expect(ranks.has("106")).toBe(false);
});
test("model sees prior identity among more than 64 equally categorized facts", () => {
  const rows = Array.from({ length: 90 }, (_, i) => ({
    ...fact(i),
    path: ["Cloud"],
    title: "Capacity",
    value: i === 0 ? "Vega cache" : "standard",
  }));
  const result = organizationCandidates(rows, "Cloud Capacity for Vega");
  expect(result.length).toBe(64);
  expect(result[0]!.key).toBe("0");
  expect(result[1]!.key).toBe("89");
});
