import { expect, test } from "bun:test";
import { createBrowserDispatch } from "../../src/server/bridge/browser-dispatch.ts";
import { splitBrowserRpcParams } from "../../src/shared/browser-rpc-compat.js";
import { submitPreparedInput } from "../../src/server/bridge/shared-input.js";
import { installSharedSessionResolvers } from "../../src/server/bridge/shared-session-routes.js";
import { createSharedThreadSubscriptions } from "../../src/server/conversation/shared-subscriptions.js";
import type { RpcRequest } from "../../src/shared/rpc-types.js";
test("both generations of browser hints are consumed locally; canonical false overrides an old true", () => {
  const x = splitBrowserRpcParams({
    threadId: "active",
    webuiPrepareInput: true,
    pandaPrepareInput: false,
    webuiProjectless: true,
  });
  expect(x.params).toEqual({ threadId: "active" });
  expect(x.flags).toEqual({ pandaPrepareInput: false, pandaProjectless: true });
});
test("an old open tab takes the shared prepare path without leaking hints to the native engine", async () => {
  const requests: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const request: RpcRequest = async (method, params) => {
    requests.push({ method, params });
    if (method === "thread/loaded/list") return { data: ["active"] };
    if (method === "thread/resume") return { thread: { id: params?.threadId } };
    return { ok: true };
  };
  const subscriptions = createSharedThreadSubscriptions(request, true);
  const bridge = createBrowserDispatch({
    isAllowedMethod: () => true,
    request,
    pendingServerRequests: new Map(),
    sendRaw: () => {},
    broadcast: () => {},
  });
  bridge.resolve("thread/resume", ({ params, flags }) =>
    flags.pandaPrepareInput === true ? { thread: { id: params.threadId, canAcceptDirectInput: true } } : undefined,
  );
  const response = await bridge.dispatch({
    type: "rpc",
    id: 1,
    method: "thread/resume",
    params: { threadId: "active", excludeTurns: true, webuiPrepareInput: true },
  });
  expect(response.result.thread.canAcceptDirectInput).toBe(true);
  expect(requests).toEqual([]);
  await bridge.dispatch({
    type: "rpc",
    id: 2,
    method: "thread/start",
    params: { cwd: "/tmp", webuiProjectless: true, pandaProjectless: false },
  });
  expect(requests[0].params).toEqual({ cwd: "/tmp" });
  bridge.resolve("turn/start", ({ params, flags }) =>
    flags.pandaPrepareInput === true
      ? submitPreparedInput(
          {
            request,
            subscribeLoaded: subscriptions.subscribeSharedThread,
            getThreadMetadata: async () => ({ id: "active" }),
            recordPrepared: () => {},
            markSubscribed: () => {
              throw new Error("An already-loaded check must not claim a subscription");
            },
          },
          "turn/start",
          params,
        )
      : undefined,
  );
  const submitted = await bridge.dispatch({
    type: "rpc",
    id: 3,
    method: "turn/start",
    params: { threadId: "active", pandaPrepareInput: true, input: [{ type: "text", text: "Answer" }] },
  });
  expect(submitted).toMatchObject({ type: "rpc/result", result: { ok: true } });
  expect(requests.slice(1)).toEqual([
    { method: "thread/loaded/list", params: { limit: 100 } },
    { method: "thread/resume", params: { threadId: "active", excludeTurns: true } },
    { method: "turn/start", params: { threadId: "active", input: [{ type: "text", text: "Answer" }] } },
  ]);
});

test("shared history only rejoins the requested thread when the daemon still has it loaded", async () => {
  const methods: string[] = [];
  let loaded = false;
  let historyThreadId = "requested";
  let status = "active";
  const request: RpcRequest = async (method, params) => {
    methods.push(method);
    if (method === "thread/loaded/list") return { data: loaded ? ["requested"] : [] };
    expect(method).toBe("thread/resume");
    expect(params).toEqual({ threadId: "requested", excludeTurns: true });
    return { thread: { id: params?.threadId } };
  };
  const bridge = createBrowserDispatch({
    isAllowedMethod: () => true,
    request,
    pendingServerRequests: new Map(),
    sendRaw: () => {},
    broadcast: () => {},
  });
  const readHistory = async () => ({ thread: { id: historyThreadId, status: { type: status } } });
  const subscriptions = createSharedThreadSubscriptions(request, true);
  const hooks = installSharedSessionResolvers(
    bridge,
    {
      ...subscriptions,
      getThreadMetadata: async (id) => ({ id }),
      readConversationHistory: readHistory,
      readBrowserThread: readHistory,
      readBrowserTurns: async () => undefined,
      readLiveThread: async () => undefined,
      observeNativeThreadState: () => ({ isCurrent: () => true, recordPaths: () => {}, recordReview: () => {} }),
    },
    request,
    true,
  );
  bridge.after(hooks.subscribeFromRead);
  const read = (method: string) => bridge.dispatch({ type: "rpc", id: 1, method, params: { threadId: "requested" } });

  expect(await read("host/thread/history")).toMatchObject({ type: "rpc/result" });
  expect(methods).toEqual(["thread/loaded/list"]);
  loaded = true;
  historyThreadId = "other";
  await read("thread/read");
  historyThreadId = "requested";
  status = "idle";
  await read("thread/read");
  expect(methods).toEqual(["thread/loaded/list"]);
  status = "active";
  await Promise.all([read("host/thread/history"), read("thread/read")]);
  expect(methods).toEqual(["thread/loaded/list", "thread/loaded/list", "thread/resume"]);
  subscriptions.clearSubscriptions();
  loaded = false;
  expect(await read("thread/read")).toMatchObject({ type: "rpc/result" });
  expect(methods).toEqual(["thread/loaded/list", "thread/loaded/list", "thread/resume", "thread/loaded/list"]);
});
