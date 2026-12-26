import { expect, test } from "bun:test";
import { ProjectDirectoryPolicy } from "../../src/server/projects/directory-policy.js";
import {
  registerApplicationRoot,
  trackApplicationDirectory,
  rememberApplicationSession,
  isApplicationSession,
} from "../../src/server/engines/application-tools/sessions.js";

test("application threads stay out of ordinary sessions even before start binding and after scratch cleanup", async () => {
  const root = "/isolated/creation-visibility";
  registerApplicationRoot(root);
  const untrack = trackApplicationDirectory(root + "/run-current"),
    policy = new ProjectDirectoryPolicy("/isolated", true);
  policy.protectSessions(isApplicationSession);
  const thread = { id: "internal-current", cwd: root + "/run-current" },
    previous = { id: "internal-previous", cwd: root + "/run-previous" },
    normal = { id: "normal-coding", cwd: "/isolated/project" };
  expect(policy.remember(normal)).toBe(true);
  expect(policy.remember(thread)).toBe(false);
  untrack();
  expect(policy.remember(thread)).toBe(false);
  expect(policy.envelope({ method: "thread/started", params: { thread: previous } })).toBe(false);
  rememberApplicationSession("internal-known");
  const result: any = await policy.list(
    "thread/list",
    { data: [normal, thread, previous, { id: "internal-known" }] },
    async () => null,
  );
  expect(result.data).toEqual([normal]);
  await expect(
    policy.assertRequest("thread/resume", { threadId: thread.id }, {}, async () => thread),
  ).rejects.toThrow();
  await expect(
    policy.assertRequest("thread/read", { threadId: "unlisted-internal" }, {}, async () => ({
      id: "unlisted-internal",
      cwd: root + "/run-other",
    })),
  ).rejects.toThrow();
  expect(isApplicationSession("outside", { cwd: root + "-other/run" })).toBe(false);
});

test("replica lookups filter a newly protected session and preserve notification order", async () => {
  const policy = new ProjectDirectoryPolicy("/", true);
  const known = new Set<string>(),
    remote = new Set<string>(),
    reads: string[][] = [],
    sent: string[] = [];
  policy.protectSessions(
    (id) => known.has(id),
    async (ids) => {
      reads.push(ids);
      for (const id of ids) if (remote.has(id)) known.add(id);
    },
  );
  expect(await policy.admit({ id: "owned" })).toBe(true);
  remote.add("owned");
  const enqueue = policy.deliveryQueue();
  enqueue({ payload: { params: { threadId: "owned" } } }, () => sent.push("leak"));
  enqueue({ params: { thread: { id: "owned" } } }, () => sent.push("duplicate"));
  enqueue({ threadId: "visible" }, () => sent.push("ok"));
  await new Promise<void>((resolve) =>
    enqueue({}, () => {
      sent.push("last");
      resolve();
    }),
  );
  expect(sent).toEqual(["ok", "last"]);
  expect(reads).toEqual([["owned"], ["owned", "visible"]]);
  expect(await policy.admit({ id: "owned" })).toBe(false);
});

test("a failed visibility refresh suppresses session data and allows the queue to recover", async () => {
  const policy = new ProjectDirectoryPolicy("/", true);
  let unavailable = true;
  policy.protectSessions(
    () => false,
    async () => {
      if (unavailable) throw new Error("offline");
    },
  );
  const enqueue = policy.deliveryQueue(),
    sent: string[] = [];
  async function deliver() {
    enqueue({ threadId: "visible" }, () => sent.push("session"));
    await new Promise<void>((resolve) => enqueue({}, resolve));
  }
  await deliver();
  expect(sent).toEqual([]);
  unavailable = false;
  await deliver();
  expect(sent).toEqual(["session"]);
});
