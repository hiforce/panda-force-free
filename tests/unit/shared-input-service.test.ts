import { expect, test } from "bun:test";
import { createSharedThreadSubscriptions } from "../../src/server/conversation/shared-subscriptions.js";
import {
  prepareSharedInput,
  readSharedRecoveryState,
  submitPreparedInput,
} from "../../src/server/bridge/shared-input.js";
import type { RpcRequest } from "../../src/shared/rpc-types.js";

test("an already loaded CLI thread accepts preparation without scanning its journal", async () => {
  const calls: any[] = [];
  const result = await prepareSharedInput(
    {
      request: async (method: string, params: any) => {
        calls.push({ method, params });
        if (method !== "thread/loaded/list") throw new Error("Must not resume the loaded thread");
        return params.cursor ? { data: ["cli"], nextCursor: null } : { data: ["other"], nextCursor: "page2" };
      },
      getThreadMetadata: async () => ({ id: "cli", cwd: "/home/code", canAcceptDirectInput: null }),
    },
    { threadId: "cli" },
  );
  expect(calls.map((call) => call.method)).toEqual(["thread/loaded/list", "thread/loaded/list"]);
  expect(result.thread.canAcceptDirectInput).toBe(true);
  expect(result.pandaAlreadyLoaded).toBe(true);
});

test("a stored unloaded thread is resumed with history excluded", async () => {
  const calls: any[] = [];
  const result = await prepareSharedInput(
    {
      request: async (method: string, params: any) => {
        calls.push({ method, params });
        return method === "thread/loaded/list" ? { data: [], nextCursor: null } : { thread: { id: "stored" } };
      },
      getThreadMetadata: async () => {
        throw new Error("Not loaded");
      },
    },
    { threadId: "stored", excludeTurns: false },
  );
  expect(calls[1]).toEqual({ method: "thread/resume", params: { threadId: "stored", excludeTurns: true } });
  expect(result.thread.id).toBe("stored");
});

test("a disconnected daemon is not treated as an unloaded thread", async () => {
  await expect(
    prepareSharedInput(
      {
        request: async () => {
          throw new Error("Daemon disconnected");
        },
        getThreadMetadata: async () => ({ id: "cli" }),
      },
      { threadId: "cli" },
    ),
  ).rejects.toThrow("Daemon disconnected");
});

test("shared recovery reads one summary turn and preserves status and error", async () => {
  const turn = { id: "latest", status: "failed", error: { message: "Model at capacity" } };
  const result = await readSharedRecoveryState(async (method, params) => {
    expect(method).toBe("thread/turns/list");
    expect(params).toEqual({ threadId: "cli", limit: 1, sortDirection: "desc", itemsView: "summary" });
    return { data: [turn] };
  }, "cli");
  expect(result.thread.turns).toEqual([turn]);
  await expect(readSharedRecoveryState(async () => ({}), "cli")).rejects.toThrow("state unavailable");
});

test("loaded input is submitted once without hydrating history or falsely marking a subscription", async () => {
  for (const method of ["turn/start", "turn/steer"]) {
    const calls: any[] = [];
    const params = { threadId: "loaded", input: [{ type: "text", text: "Answer" }] };
    const result = await submitPreparedInput(
      {
        request: async (operation, input) => {
          calls.push({ operation, input });
          if (operation === "thread/loaded/list") return { data: ["loaded"] };
          if (operation === method) return { accepted: true };
          throw new Error("Unexpected native operation: " + operation);
        },
        getThreadMetadata: async () => ({ id: "loaded", canAcceptDirectInput: false }),
        recordPrepared: (prepared) => expect(prepared.thread.canAcceptDirectInput).toBe(true),
        subscribeLoaded: async (threadId) => {
          calls.push({ operation: "subscribe", input: threadId });
        },
        markSubscribed: () => {
          throw new Error("The loaded-list check is not a subscription");
        },
      },
      method,
      params,
    );
    expect(result).toEqual({ accepted: true });
    expect(calls.map((call) => call.operation)).toEqual(["thread/loaded/list", "subscribe", method]);
    expect(calls[1].input).toBe("loaded");
    expect(calls[2].input).toEqual(params);
  }
});

test("unloaded input resumes on the same connection before submission and never submits after preparation fails", async () => {
  for (const fail of [false, true]) {
    const calls: string[] = [];
    const dispatch = submitPreparedInput(
      {
        request: async (method, params) => {
          calls.push(method);
          if (method === "thread/loaded/list") return { data: [] };
          if (method === "thread/resume") {
            expect(params.excludeTurns).toBe(true);
            if (fail) throw new Error("Synthetic preparation failure");
            return { thread: { id: "stored" } };
          }
          if (method === "turn/start") return { accepted: true };
          throw new Error(method);
        },
        getThreadMetadata: async () => {
          throw new Error("Not loaded");
        },
        recordPrepared: () => calls.push("record"),
        markSubscribed: () => calls.push("subscribed"),
        subscribeLoaded: async () => {
          throw new Error("Unloaded thread must resume only once");
        },
      },
      "turn/start",
      { threadId: "stored", input: [{ type: "text", text: "Answer" }] },
    );
    if (fail) {
      await expect(dispatch).rejects.toThrow("Synthetic preparation failure");
      expect(calls).toEqual(["thread/loaded/list", "thread/resume"]);
    } else {
      await expect(dispatch).resolves.toEqual({ accepted: true });
      expect(calls).toEqual(["thread/loaded/list", "thread/resume", "record", "subscribed", "turn/start"]);
    }
  }
});

test("an input acknowledgement timeout is propagated without replaying an accepted mutation", async () => {
  const calls: string[] = [];
  const failure = new Error("Input acknowledgement timed out");
  await expect(
    submitPreparedInput(
      {
        request: async (method) => {
          calls.push(method);
          if (method === "thread/loaded/list") return { data: ["loaded"] };
          throw failure;
        },
        getThreadMetadata: async () => ({ id: "loaded" }),
        recordPrepared: () => {},
        markSubscribed: () => {},
        subscribeLoaded: async () => {},
      },
      "turn/start",
      { threadId: "loaded", input: [{ type: "text", text: "Answer" }] },
    ),
  ).rejects.toBe(failure);
  expect(calls).toEqual(["thread/loaded/list", "turn/start"]);
});

test("a slow loaded lookup or subscription cannot send input after preparation has expired", async () => {
  for (const stage of ["loaded", "subscribe"]) {
    const held = Promise.withResolvers<void>();
    const continued = Promise.withResolvers<void>();
    const calls: string[] = [];
    const timeout = submitPreparedInput(
      {
        request: async (method) => {
          calls.push(method);
          if (method === "thread/loaded/list") {
            if (stage === "loaded") {
              await held.promise;
              continued.resolve();
              return { data: [], nextCursor: "too-late" };
            }
            return { data: ["active"] };
          }
          throw Error("Input crossed the preparation deadline");
        },
        getThreadMetadata: async () => ({ id: "active" }),
        recordPrepared: () => calls.push("record"),
        subscribeLoaded: async () => {
          calls.push("subscribe");
          await held.promise;
          continued.resolve();
        },
        markSubscribed: () => {
          throw Error("Unexpected native resume");
        },
      },
      "turn/steer",
      { threadId: "active", expectedTurnId: "running" },
      30,
    );
    await expect(timeout).rejects.toMatchObject({ code: "input_preparation_timeout" });
    held.resolve();
    await continued.promise;
    await Bun.sleep(0);
    expect(calls).toEqual(stage === "loaded" ? ["thread/loaded/list"] : ["thread/loaded/list", "record", "subscribe"]);
  }
});

test("an expired input does not start a subscription after an older history lookup says unloaded", async () => {
  const calls: string[] = [];
  const loaded = Promise.withResolvers<boolean>();
  const request: RpcRequest = async (method) => {
    calls.push(method);
    if (method === "thread/loaded/list") return { data: ["active"] };
    throw Error("An expired input cannot request another operation");
  };
  const subscriptions = createSharedThreadSubscriptions(request, true);
  const old = subscriptions.subscribeSharedThread("active", () => loaded.promise);
  const pending = submitPreparedInput(
    {
      request,
      getThreadMetadata: async () => ({ id: "active" }),
      recordPrepared: () => {},
      markSubscribed: subscriptions.markSubscribed,
      subscribeLoaded: subscriptions.subscribeSharedThread,
    },
    "turn/steer",
    { threadId: "active", expectedTurnId: "running" },
    30,
  );
  await expect(pending).rejects.toMatchObject({ code: "input_preparation_timeout" });
  loaded.resolve(false);
  await old;
  await Bun.sleep(0);
  expect(calls).toEqual(["thread/loaded/list"]);
});

test("prepared steering never submits after an in-flight subscription is superseded", async () => {
  for (const stage of ["loaded", "rejoin"]) {
    const calls: string[] = [];
    const waiting = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const prepared = Promise.withResolvers<void>();
    const request: RpcRequest = async (method) => {
      calls.push(method);
      if (method === "thread/loaded/list") return { data: ["active"] };
      if (method === "thread/resume") {
        waiting.resolve();
        await finish.promise;
        return { thread: { id: "active" } };
      }
      throw new Error("The unprepared input reached the transport");
    };
    const subscriptions = createSharedThreadSubscriptions(request, true);
    const history = subscriptions.subscribeSharedThread("active", async () => {
      if (stage === "loaded") {
        waiting.resolve();
        await finish.promise;
      }
      return true;
    });
    await waiting.promise;
    const submission = submitPreparedInput(
      {
        request,
        getThreadMetadata: async () => ({ id: "active" }),
        recordPrepared: () => prepared.resolve(),
        subscribeLoaded: subscriptions.subscribeSharedThread,
        markSubscribed: subscriptions.markSubscribed,
      },
      "turn/steer",
      { threadId: "active", expectedTurnId: "turn" },
    );
    await prepared.promise;
    subscriptions.clearSubscriptions();
    finish.resolve();
    await expect(submission).rejects.toMatchObject({ code: "input_preparation_disconnected" });
    await history;
    expect(calls).toEqual(stage === "loaded" ? ["thread/loaded/list"] : ["thread/resume", "thread/loaded/list"]);
  }
});

test("prepared input never dispatches when resume did not confirm the requested native thread", async () => {
  const calls: string[] = [];
  await expect(
    submitPreparedInput(
      {
        request: async (method) => {
          calls.push(method);
          if (method === "thread/loaded/list") return { data: [] };
          return { thread: { id: "another-thread" } };
        },
        getThreadMetadata: async () => ({ id: "requested" }),
        recordPrepared: () => {
          throw new Error("Invalid results must not be recorded");
        },
        markSubscribed: () => {
          throw new Error("Invalid results must not mark the thread subscribed");
        },
        subscribeLoaded: async () => {
          throw new Error("Invalid results must not subscribe");
        },
      },
      "turn/start",
      { threadId: "requested" },
    ),
  ).rejects.toThrow("wrong thread");
  expect(calls).toEqual(["thread/loaded/list", "thread/resume"]);
});

test("a malformed loaded page does not trigger a shared journal resume", async () => {
  for (const page of [{}, { data: { id: "stored" } }, { data: ["stored"], nextCursor: 123 }, { data: [undefined] }]) {
    const calls: string[] = [];
    await expect(
      prepareSharedInput(
        {
          request: async (method) => {
            calls.push(method);
            return page;
          },
          getThreadMetadata: async () => ({ id: "stored" }),
        },
        { threadId: "stored" },
      ),
    ).rejects.toThrow("loaded thread list unavailable");
    expect(calls).toEqual(["thread/loaded/list"]);
  }
});

test("a loaded-thread cursor cycle fails without resuming or submitting input", async () => {
  const cursors: unknown[] = [];
  await expect(
    prepareSharedInput(
      {
        request: async (method, params) => {
          expect(method).toBe("thread/loaded/list");
          const cursor = params?.cursor;
          cursors.push(cursor);
          if (cursors.length > 3) throw new Error("Too many test requests");
          return { data: [], nextCursor: cursor === "first" ? "second" : "first" };
        },
        getThreadMetadata: async () => ({ id: "cli" }),
      },
      { threadId: "cli" },
    ),
  ).rejects.toThrow("cursor repeated");
  expect(cursors).toEqual([undefined, "first", "second"]);
});
