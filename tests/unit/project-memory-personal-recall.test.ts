import { expect, test } from "bun:test";
import type { MemoryEntry } from "../../src/shared/project-memory/contracts.js";
import {
  modelExcerpt,
  organizationSourceExcerpts,
  organizationSourceRanges,
  summaryExcerpt,
} from "../../src/server/project-memory/model-review.js";
import { organizationCli } from "../../src/server/project-memory/organization-tools.js";
import { personalRecallMatches, personalRecallTopics } from "../../src/server/project-memory/personal-recall.js";
import { matchingMemories, projectMemoryMatcher } from "../../src/server/project-memory/projection.js";
import {
  affectPriority,
  associationRanks,
  prefersPositiveRecall,
} from "../../src/server/project-memory/association.js";

const source = "ordinary-source";
function memory(key: string, scope = "project", value = key): MemoryEntry {
  return {
    id: key + "/" + scope,
    key,
    scope,
    version: value,
    value,
    state: "active",
    sources: [{ conversationId: source, messageId: key }],
  };
}

test("natural personal questions recall legacy and project memories without internal keys or a ready index", () => {
  const records = [
    memory("user-food-preferences", "user"),
    memory("user-profession", "user"),
    memory("user-profile", "user"),
    memory("user-hobbies"),
    memory("build-timeout"),
    { ...memory("member-profile"), team: true as const },
  ];
  for (const prompt of [
    "测试一下，你知道我的信息和爱好吗？",
    "现在你对我了解多少？",
    "你而家對我有幾多了解？",
    "你現在對我有多少瞭解？",
    "How much do you know about me",
    "你還記得我的個人資料和興趣嗎？",
    "What do you remember about me and my interests?",
  ]) {
    const found = matchingMemories(
      records,
      projectMemoryMatcher(prompt)!,
      "other-conversation",
      () => false,
      personalRecallMatches(prompt),
    );
    expect(found.map(({ key }) => key)).toEqual([
      "user-profile",
      "user-profession",
      "user-hobbies",
      "user-food-preferences",
    ]);
  }
  const food = "你还记得我喜欢吃什么吗？";
  expect(
    matchingMemories(
      records,
      projectMemoryMatcher(food)!,
      "other-conversation",
      () => false,
      personalRecallMatches(food),
    ).map(({ key }) => key),
  ).toEqual(["user-food-preferences"]);
  for (const prompt of [
    "Summarize the project profile",
    "关于我的工作流，你知道哪些问题？",
    "你对我的工作目录了解多少？",
    "你对这个项目了解多少？",
    "What is my work directory?",
  ])
    expect(personalRecallTopics(prompt)).toEqual([]);
  const overview = "What do you remember about me?";
  expect(
    matchingMemories(records, projectMemoryMatcher(overview)!, source, () => false, personalRecallMatches(overview)),
  ).toEqual([]);
});

test("personal recall follow-ups keep the last explicit question and stop at a topic change", () => {
  const anchor = "What do you remember about me?";
  const profile = memory("user-profile");
  for (const query of ["还有没有补充？", "還有沒有補充？", "仲有冇補充？", "Any updates?"]) {
    expect(personalRecallMatches(query, [anchor, "Anything else?"])?.(profile)).toBe(0);
    expect(personalRecallMatches(query, [anchor, "What is the release schedule?"])).toBeUndefined();
    expect(personalRecallMatches(query)).toBeUndefined();
  }
  expect(personalRecallMatches("Show me the release schedule.", [anchor])).toBeUndefined();
});

test("questions about one's children recall both matching project profiles in all supported languages", () => {
  const children = ["user-child-index-one-profile", "user-child-index-two-profile"];
  const records = [
    ...children.map((key) => memory(key)),
    memory("user-parent-profile"),
    memory("user-profile"),
    memory("child-process-timeout"),
    memory("user-child-other-project-profile", "release"),
    { ...memory("user-child-withdrawn-profile"), state: "withdrawn" as const },
    { ...memory("user-child-conflicting-profile"), state: "conflict" as const },
  ];
  const recall = (prompt: string, existing: MemoryEntry[] = []) =>
    matchingMemories(
      records,
      projectMemoryMatcher(prompt)!,
      "private-target",
      () => false,
      personalRecallMatches(prompt),
      existing,
    ).map(({ key }) => key);
  for (const prompt of [
    "我的小孩情况？",
    "你還記得我啲仔女嗎？",
    "我小孩的情況是什麼？",
    "What do you remember about my kids?",
  ]) {
    expect(recall(prompt)).toEqual(children);
    expect(recall(prompt, [records[0]!])).toEqual(children.slice(1));
  }
  expect(recall("你知道我的家人有哪些嗎？")).toEqual(["user-parent-profile", ...children]);
  expect(recall("现在你对我了解多少？")).toEqual(["user-profile", children[0]!, "user-parent-profile", children[1]!]);
  expect(recall("How does my child process work?")).toEqual([]);
  expect(recall("別人的小孩情況？")).toEqual([]);
});

test("organization sends only contiguous text from a message with a link", () => {
  const statement = "I grow alpine plants. https://example.test/archive I collect old maps.";
  expect(modelExcerpt(statement)).toBeNull();
  expect(organizationSourceExcerpts(statement)).toEqual(["I grow alpine plants.", "I collect old maps."]);
  expect(organizationSourceExcerpts("https://example.test/archive")).toEqual([]);
  expect(organizationSourceExcerpts("I grow alpine plants. https://example.test/archive\n> Quoted content")).toEqual([
    "I grow alpine plants.",
  ]);
  expect(
    organizationSourceExcerpts("I grow alpine plants. https://example.test/archive API key: fixture-value"),
  ).toEqual([]);
});

test("association ranking separates user emphasis and independent repeated evidence from query relevance", async () => {
  const entry: MemoryEntry = {
    ...memory("recent-visit", "project", "上週去了青石灣，沿海散步很放鬆。"),
    annotations: { kind: "event", importance: 15, keywords: ["青石灣"], aliases: ["海邊小旅行"], path: ["history"] },
  };
  const duplicate = { ...entry, sources: [...entry.sources, ...entry.sources] };
  const repeated = { ...entry, sources: [...entry.sources, { conversationId: source, messageId: "another-message" }] };
  const score = (candidate: MemoryEntry, text = "海邊小旅行") =>
    associationRanks(text, [candidate], () => true, 1).get(entry.id);
  expect(score(entry)).toBeGreaterThan(0);
  expect(score(duplicate)).toBe(score(entry));
  expect(score(repeated)).toBeGreaterThan(score(entry)!);
  expect(score({ ...repeated, annotations: { ...repeated.annotations, importance: 100 } }, "飯店預約")).toBeUndefined();
  const raw = "I prefer walking by the shore.";
  const cli = organizationCli({ job: "c".repeat(32), sources: [{ id: "source", user: raw }], existing: [] });
  await cli.submit(
    JSON.stringify({
      entries: [
        {
          key: "user-favorite-outings",
          value: "Prefers walking by the shore.",
          sourceId: "source",
          quote: raw,
          annotations: {
            kind: "preference",
            keywords: ["shore"],
            aliases: ["coastal walks"],
            path: ["Leisure", "Travel"],
            importance: 72,
          },
        },
      ],
    }),
  );
  expect(cli.result()?.[0]).toMatchObject({
    sourceRange: { start: 0, end: raw.length },
    annotations: { importance: 72 },
  });
});

test("an uncommon Traditional Chinese place name survives word segmentation", () => {
  const value = "上週去了銀礫灣，沿海散步很放鬆。";

  const entry: MemoryEntry = {
    id: "visit",
    key: "episode-visit",
    scope: "project",
    version: "v1",
    state: "active",
    sources: [],
    value,
    annotations: { kind: "event", importance: 15, keywords: ["銀礫灣"], aliases: [], path: ["history"] },
    episode: true,
  };
  expect(associationRanks("銀礫灣", [entry], () => true, Date.now()).has(entry.id)).toBe(true);
  expect(associationRanks("你還記得銀礫灣嗎？", [entry], () => true, Date.now()).has(entry.id)).toBe(true);
});

test("broad recall favors good memories while an explicit painful subject remains accessible", () => {
  const positive = memory("user-profile-happy", "project", "I enjoyed the coastal walk.");
  const negative = { ...memory("user-profile-painful", "project", "The injury was painful."), title: "The injury" };
  const overview = "What do you remember about me?";
  const direct = "What do you remember about the injury?";
  expect(prefersPositiveRecall(overview)).toBe(true);
  for (const question of ["现在你对我了解多少？", "你現在對我瞭解多少？", "而家你對我有幾多了解？"])
    expect(prefersPositiveRecall(question)).toBe(true);
  expect(prefersPositiveRecall(direct)).toBe(false);
  expect(
    matchingMemories(
      [negative, positive],
      projectMemoryMatcher(overview)!,
      "private",
      undefined,
      personalRecallMatches(overview),
      [],
      new Map(),
      affectPriority,
    ).map(({ id }) => id),
  ).toEqual([positive.id]);
  expect(matchingMemories([negative, positive], projectMemoryMatcher(direct)!, "private").map(({ id }) => id)).toEqual([
    negative.id,
  ]);
});

test("repository addresses can be recorded and recalled with their authored project", async () => {
  const url = "https://github.com/example/meridian";
  const authored = `I maintain Meridian, an open-source tool: ${url}.`;
  expect(organizationSourceExcerpts(authored)).toEqual([authored]);
  expect(
    organizationSourceExcerpts(`${authored} https://github.com/example/private#private-section I maintain tool docs.`),
  ).toEqual([authored, "I maintain tool docs."]);
  const context = { job: "e".repeat(32), existing: [], sources: [{ id: "source", user: authored }] };
  const proposal = {
    key: "user-open-source-project-meridian",
    sourceId: "source",
    value: `Maintains Meridian: ${url}`,
    quote: authored,
  };
  const cli = organizationCli(context);
  await cli.submit(JSON.stringify({ entries: [proposal] }));
  expect(cli.result()?.[0]?.value).toContain(url);
  for (const value of ["https://github.com/example/another-project", `${url}?token=signed`]) {
    await expect(
      organizationCli(context).submit(JSON.stringify({ entries: [{ ...proposal, value }] })),
    ).rejects.toMatchObject({ code: "invalidInput" });
  }
  const entry = memory(proposal.key);
  expect(personalRecallMatches("你知道我做了哪些开源项目？")?.(entry)).toBe(0);
  expect(personalRecallMatches("還有沒有補充？", ["你對我了解多少？"])?.(entry)).toBeGreaterThanOrEqual(0);
});

test("legacy project aliases re-use identity and different qualified values remain isolated", () => {
  const title = "Favorite foods";
  const same = memory("user-food-preferences", "user", "Yuzu tea");
  const current = { ...memory("user-food-preferences", "project", "Yuzu tea"), title };
  const named = memory("user-food-preferences", "release", "Coffee");
  const prompt = "What are my favorite foods?";
  const match = projectMemoryMatcher(prompt)!;
  expect(
    matchingMemories([same, current, named], match, "other", () => true, personalRecallMatches(prompt)),
  ).toHaveLength(1);
  expect(
    matchingMemories(
      [same, { ...current, value: "Black tea" }, named],
      match,
      "other",
      () => true,
      personalRecallMatches(prompt),
    ),
  ).toEqual([]);
});

test("organization creates project entries and updates a legacy memory without splitting its history", async () => {
  const job = "f".repeat(32);
  const sourceId = "source";
  const quote = "The favorite drink is yuzu tea.";
  const context = { job, existing: [], sources: [{ id: sourceId, user: quote }] };
  const proposal = { key: "user-food-preferences", value: "Yuzu tea", sourceId, quote };
  const create = organizationCli(context);
  await create.submit(JSON.stringify({ entries: [{ ...proposal, scope: "user" }] }));
  expect(create.result()).toMatchObject([{ scope: "project" }]);
  const edit = organizationCli({
    ...context,
    existing: [{ key: proposal.key, scope: "user", value: "Water", version: "prior" }],
  });
  await edit.submit(JSON.stringify({ entries: [{ ...proposal, action: "replace" }] }));
  expect(edit.result()).toMatchObject([{ scope: "user", replaces: true, expectedVersion: "prior" }]);
});

test("attachment metadata and redacted lines do not suppress independent evidence", () => {
  const name = "Region-Cluster-Production-Operations-Deployment-Guide-20261207.md";
  const request = "请记住机房的集群配置";
  const attachment = 'Attached file: "' + name + '"\n/work/attachments/input/uuid/' + name;
  const text = [
    request,
    attachment,
    "password:",
    "short-value",
    ["-----BEGIN", "PRIVATE KEY-----"].join(" "),
    "protected",
    ["-----END", "PRIVATE KEY-----"].join(" "),
    "生产集群有三个控制节点。",
  ].join("\r\n");
  expect(organizationSourceExcerpts(text)).toEqual([request, "生产集群有三个控制节点。"]);
  for (const { user, offset } of organizationSourceRanges(text))
    expect(text.slice(offset, offset + user.length)).toBe(user);
  expect(organizationSourceExcerpts(attachment)).toEqual([]);
  expect(organizationSourceExcerpts(request + " " + "x".repeat(64) + " 生产集群")).toEqual([request, "生产集群"]);
  expect(summaryExcerpt(text)).not.toMatch(/protected|short-value|attachments|Guide/u);
  expect(summaryExcerpt(text)).toContain("生产集群有三个控制节点。");
  expect(summaryExcerpt("password: value")).toBeUndefined();
  expect(organizationSourceExcerpts("生产机房".repeat(900))).toEqual(["生产机房".repeat(900)]);
});

test("mixed-language questions retain short project identifiers with a second matching term", () => {
  const fact = {
    ...memory("cluster", "project", "NJ 机房的 Kubernetes 集群已配置三台控制节点和八台工作节点。"),
    title: "NJ集群拓扑",
  };
  const unrelated = memory("other", "project", "The service is in another region.");
  const query = "你知道nj机房的k8s搭建情况吗？";
  const ranks = associationRanks(query, [fact, unrelated], () => true, Date.now());
  expect(
    matchingMemories([fact, unrelated], projectMemoryMatcher(query)!, "another", () => true, undefined, [], ranks),
  ).toEqual([fact]);
  expect(associationRanks("is it in", [unrelated], () => true, Date.now()).size).toBe(0);
  expect(associationRanks(query, [fact], () => false, Date.now()).size).toBe(0);
});

test("the handbook is a live project view and never keeps retired, private or duplicate topics", async () => {
  const { coreEntries, topicRanks } = await import("../../src/server/project-memory/handbook.js");
  const foundation: MemoryEntry = {
    ...memory("studio", "project", "Studio East hosts the edit suite"),
    annotations: {
      kind: "fact",
      importance: 99,
      path: ["Studio", "East"],
      keywords: ["Studio East", "edit suite"],
      aliases: [],
    },
  };
  const detail: MemoryEntry = {
    ...foundation,
    id: "room",
    value: "The edit suite is in room twelve",
    annotations: { ...foundation.annotations!, importance: 71 },
  };
  const unrelated = {
    ...memory("garden"),
    annotations: { ...foundation.annotations!, path: ["Garden"], keywords: [], importance: 50 },
  };
  expect(
    coreEntries(
      [
        foundation,
        detail,
        unrelated,
        { ...foundation, id: "other", scope: "preview" },
        { ...foundation, id: "retired", state: "withdrawn" },
      ],
      Date.now(),
    ),
  ).toEqual([foundation]);
  expect(coreEntries([{ ...foundation, state: "conflict" }], Date.now())).toEqual([]);
  const ranks = new Map([[foundation.id, 0.8]]);
  topicRanks([foundation, detail, unrelated], ranks);
  expect(ranks.get(detail.id)).toBeGreaterThan(0);
  expect(ranks.has(unrelated.id)).toBe(false);
});
