import { afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import { createI18nRuntime } from "../../src/shared/i18n/runtime.js";
import { BRIDGE_NOT_DISPATCHED } from "../../src/shared/bridge-errors.js";
import { createTransport } from "../../src/client/transport/index.js";
import { assembleConnection } from "../../src/client/application/connection.js";
import { deliveryIsUncertain } from "../../src/client/application/input-errors.js";
import { createStateFixture } from "../support/state-fixture.js";

const originalEventSource = globalThis.EventSource;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  jest.useFakeTimers();
  globalThis.EventSource = class {
    static CLOSED = 2;
    readyState = 0;
    close() {
      this.readyState = 2;
    }
  } as any;
});

afterEach(() => {
  jest.useRealTimers();
  mock.restore();
  globalThis.EventSource = originalEventSource;
  globalThis.fetch = originalFetch;
});

function fixture(transport = "ws") {
  const sent: any[] = [];
  class SocketResource {
    readyState = WebSocket.OPEN;
    onopen: unknown = null;
    onclose: unknown = null;
    onerror: unknown = null;
    onmessage: unknown = null;
    send(raw: string) {
      sent.push(JSON.parse(raw));
    }
    close = mock();
  }
  const socket = new SocketResource();
  const { state, mutations } = createStateFixture({
    transport,
    ws: transport === "ws" ? socket : null,
    events: null,
    rpcId: 1,
    pending: new Map(),
  });
  const onAuthCheck = mock();
  const onMessage = mock();
  const api = createTransport({
    state,
    mutations,
    onMessage,
    setStatus: () => {},
    onAuthCheck,
    onSseDisrupted: () => {},
    translate: createI18nRuntime({ preference: "en" }).t,
  });
  return { api, state, mutations, socket, sent, onAuthCheck, onMessage };
}

describe("bridge request delivery deadlines", () => {
  test("reports that an input was never sent when the socket is still connecting", async () => {
    const f = fixture();
    f.socket.readyState = WebSocket.CONNECTING;
    const error = await f.api.rpc("turn/steer", { threadId: "cli" }).catch((failure) => failure);
    expect(error.code).toBe(BRIDGE_NOT_DISPATCHED);
    expect(deliveryIsUncertain(error, true)).toBe(false);
    expect(f.sent).toHaveLength(0);
    expect(f.state.pending.size).toBe(0);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("a switch still leaves already submitted steering unconfirmed", async () => {
    const f = fixture();
    const previous = f.api.rpc("thread/list").catch((failure) => failure);
    jest.advanceTimersByTime(1_000);
    const steering = f.api.rpc("turn/steer", { threadId: "cli" }).catch((failure) => failure);
    jest.advanceTimersByTime(44_000);
    expect((await previous).code).toBe("bridge_timeout");
    const error = await steering;
    expect(error.silentTransportSwitch).toBe(true);
    expect(deliveryIsUncertain(error, true)).toBe(true);
    expect(f.sent.map((call) => call.method)).toEqual(["thread/list", "turn/steer"]);
    expect(f.state.pending.size).toBe(0);
  });

  test("a lost preparation reply times out and switches transport without submitting input", async () => {
    const f = fixture();
    const result = f.api.rpc("thread/resume", { threadId: "cli", pandaPrepareInput: true }).catch((error) => error);
    jest.advanceTimersByTime(45_000);
    expect(f.state.pending.size).toBe(0);
    expect((await result).message).toContain("timed out");
    expect(f.state.transport).toBe("sse");
    expect(f.socket.close).toHaveBeenCalledTimes(1);
    expect(f.sent.map((call) => call.method)).toEqual(["thread/resume"]);
  });

  test("ignores messages and authentication prompts from a retired event stream", async () => {
    const f = fixture();
    const request = f.api.rpc("thread/list").catch(() => undefined);
    jest.advanceTimersByTime(45_000);
    await request;
    const retired = f.state.events;
    const message = retired.onmessage;
    message({ data: JSON.stringify({ type: "bridge/status", status: "connected" }) });
    expect(f.onMessage).toHaveBeenCalledTimes(1);
    f.mutations.set("events", null);
    message({ data: JSON.stringify({ type: "bridge/status", status: "connected" }) });
    message({ data: JSON.stringify({ type: "auth/required" }) });
    expect(f.onMessage).toHaveBeenCalledTimes(1);
    expect(f.onAuthCheck).not.toHaveBeenCalled();
  });

  test("invalid visibility hints cannot block successful acknowledgements", async () => {
    const result = { thread: { id: "original" } };
    for (const transport of ["ws", "sse"]) {
      const f = fixture(transport);
      const applyProjectVisibility = mock();
      const connection = assembleConnection({
        state: f.state,
        mutations: f.mutations,
        sidebarPort: { applyProjectVisibility },
      } as unknown as Parameters<typeof assembleConnection>[0]);
      const message = { type: "rpc/result", result, projectVisibility: { revision: 1 } };
      f.onMessage.mockImplementation(connection.handle);
      if (transport === "sse") globalThis.fetch = mock(async () => Response.json(message)) as typeof fetch;
      const response = f.api.rpc("thread/read");
      if (transport === "ws") connection.handle({ ...message, id: f.sent[0].id });
      await expect(response).resolves.toEqual(result);
      expect(applyProjectVisibility).not.toHaveBeenCalled();
      expect(f.state.pending.size).toBe(0);
    }
  });

  test("a lost turn acknowledgement is never automatically sent again", async () => {
    const f = fixture();
    const result = f.api
      .rpc("turn/start", {
        threadId: "cli",
        input: [{ type: "text", text: "Run once" }],
      })
      .catch((error) => error);
    jest.advanceTimersByTime(90_000);
    expect(f.state.pending.size).toBe(0);
    expect((await result).message).toContain("timed out");
    expect(f.sent).toHaveLength(1);
    expect(f.state.pending.size).toBe(0);
  });

  test("successful replies clear their deadline and leave the socket connected", async () => {
    const f = fixture();
    const result = f.api.rpc("thread/resume", { threadId: "cli" });
    const id = f.sent[0].id;
    f.state.pending.get(id).resolve({ thread: { id: "cli" } });
    f.mutations.collection("pending").delete(id);
    expect(await result).toEqual({ thread: { id: "cli" } });
    jest.advanceTimersByTime(90_000);
    expect(f.state.transport).toBe("ws");
    expect(f.socket.close).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  test("SSE requests also time out when the HTTP reply stalls", async () => {
    const f = fixture("sse");
    let signal: AbortSignal;
    const fetchMock = mock((_url, options) => {
      signal = options.signal;
      return new Promise((_resolve, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        }),
      );
    });
    globalThis.fetch = fetchMock as any;
    const result = f.api.rpc("turn/start", { threadId: "cli" }).catch((error) => error);
    jest.advanceTimersByTime(45_000);
    expect(signal?.aborted).toBe(true);
    expect((await result).message).toContain("timed out");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});

describe("HTTP bridge connection failures", () => {
  test("a temporary input-preparation failure recovers without submitting user input", async () => {
    const f = fixture("sse");
    const fetchMock = mock()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(
        Response.json({
          type: "rpc/result",
          result: { thread: { id: "cli" } },
        }),
      );
    globalThis.fetch = fetchMock as any;
    expect(
      await f.api.rpc("thread/resume", {
        threadId: "cli",
        pandaPrepareInput: true,
      }),
    ).toEqual({ thread: { id: "cli" } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body).method)).toEqual([
      "thread/resume",
      "thread/resume",
    ]);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("persistent preparation failures are bounded and identify the failed operation", async () => {
    const f = fixture("sse"),
      cause = new TypeError("Failed to fetch");
    const fetchMock = mock(() => Promise.reject(cause));
    globalThis.fetch = fetchMock as any;
    const error = await f.api
      .rpc("thread/resume", { threadId: "cli", pandaPrepareInput: true })
      .catch((error) => error);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(error.code).toBe("bridge_network_error");
    expect(error.operation).toBe("thread/resume");
    expect(error.cause).toBe(cause);
    expect(error.message).not.toBe("Failed to fetch");
    expect(deliveryIsUncertain(error, false)).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  test.each(["turn/start", "turn/steer", "thread/start", "thread/queue/add", "thread/resume"])(
    "a failed %s request is never replayed automatically",
    async (method) => {
      const f = fixture("sse"),
        fetchMock = mock(() => Promise.reject(new TypeError("Failed to fetch")));
      globalThis.fetch = fetchMock as any;
      const error = await f.api.rpc(method, { threadId: "cli" }).catch((error) => error);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(error.code).toBe("bridge_network_error");
      expect(deliveryIsUncertain(error, true)).toBe(true);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  test("an unreadable successful response leaves dispatched input unconfirmed", async () => {
    const f = fixture("sse"),
      fetchMock = mock(() => Promise.resolve(new Response("<html>Proxy response</html>")));
    globalThis.fetch = fetchMock as any;
    const error = await f.api.rpc("turn/start", {}).catch((error) => error);
    expect(error.code).toBe("bridge_invalid_response");
    expect(deliveryIsUncertain(error, true)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("an HTTP authentication rejection checks sign-in without replaying input", async () => {
    const f = fixture("sse"),
      fetchMock = mock(() => Promise.resolve(Response.json({ error: "Sign in required" }, { status: 401 })));
    globalThis.fetch = fetchMock as any;
    const error = await f.api.rpc("turn/start", {}).catch((error) => error);
    expect(error.status).toBe(401);
    expect(f.onAuthCheck).toHaveBeenCalledTimes(1);
    expect(deliveryIsUncertain(error, true)).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("a gateway error cannot prove that dispatched input was rejected", async () => {
    const f = fixture("sse"),
      fetchMock = mock(() => Promise.resolve(new Response("Bad Gateway", { status: 502 })));
    globalThis.fetch = fetchMock as any;
    const error = await f.api.rpc("turn/start", {}).catch((error) => error);
    expect(error.status).toBe(502);
    expect(deliveryIsUncertain(error, true)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test("native provider errors stay verbatim and are never treated as browser failures", async () => {
    const f = fixture("sse"),
      fetchMock = mock(() =>
        Promise.resolve(
          Response.json({
            type: "rpc/error",
            error: "Failed to fetch",
            code: "codex_error",
          }),
        ),
      );
    globalThis.fetch = fetchMock as any;
    const error = await f.api.rpc("thread/resume", { pandaPrepareInput: true }).catch((error) => error);
    expect(error.message).toBe("Failed to fetch");
    expect(error.code).toBe("codex_error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("HTTP engine answer acknowledgements", () => {
  test("accepts a matching answer acknowledgement", async () => {
    const { api } = fixture("sse");
    const fetchMock = mock(async (_path, options) => {
      const answer = JSON.parse(options.body);
      expect(answer).toMatchObject({ requestId: "approval", result: { decision: "accept" } });
      return Response.json({ type: "ack", id: answer.id });
    });
    globalThis.fetch = fetchMock as any;
    await expect(api.respondToEngine("approval", { decision: "accept" })).resolves.toMatchObject({ type: "ack" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["HTML", () => new Response("<h1>Gateway sign-in</h1>", { status: 200 })],
    ["wrong request ID", () => Response.json({ type: "ack", id: 99 })],
    ["missing request ID", () => Response.json({ type: "ack" })],
    ["unexpected message", () => Response.json({ type: "rpc/result" })],
  ])("rejects %s without confirming or repeating an engine answer", async (_kind, response) => {
    const { api } = fixture("sse");
    const fetchMock = mock(async () => response());
    globalThis.fetch = fetchMock as any;
    await expect(api.respondToEngine("approval", { decision: "accept" })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(0);
  });
});
