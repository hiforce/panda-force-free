import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import type { EngineEnvelope } from "../../src/shared/engine/contracts.js";
import { createCodexBridge } from "../../src/server/engines/codex-process.js";

async function fixture(reply: (message: EngineEnvelope, socket: WebSocket) => void, initializeDelay = 0) {
  const directory = mkdtempSync(join(tmpdir(), "panda-bridge-"));
  const socketPath = join(directory, "daemon.sock");
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket) =>
    socket.on("message", (raw) => {
      const message = JSON.parse(String(raw)) as EngineEnvelope;
      if (message.method === "initialize")
        setTimeout(() => socket.send(JSON.stringify({ id: message.id, result: {} })), initializeDelay);
      else if (message.id !== undefined) reply(message, socket);
    }),
  );
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  let stopping = false;
  const bridge = createCodexBridge({
    connection: { mode: "shared", socketPath },
    defaultCwd: directory,
    clientInfo: { name: "bridge_test", title: "Bridge test", version: "1" },
    isShuttingDown: () => stopping,
    onMessage: () => {},
    onConnected: () => {},
    onDisconnected: () => {},
  });
  return {
    bridge,
    async close() {
      stopping = true;
      bridge.cancelRestart();
      bridge.rejectPending(new Error("Test shutdown"));
      bridge.terminate();
      for (const socket of sockets.clients) socket.terminate();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

test("requests arriving during the initial handshake wait for the daemon", async () => {
  const f = await fixture(
    (message, socket) => socket.send(JSON.stringify({ id: message.id, result: { data: [] } })),
    50,
  );
  try {
    expect(await f.bridge.request("thread/list")).toEqual({ data: [] });
    expect(f.bridge.connected).toBe(true);
  } finally {
    await f.close();
  }
});

test("a disconnected read recovers after one shared daemon reconnect", async () => {
  let reads = 0;
  const f = await fixture((message, socket) => {
    if (++reads === 1) socket.terminate();
    else socket.send(JSON.stringify({ id: message.id, result: { data: ["thread"] } }));
  });
  try {
    expect(await f.bridge.request("thread/list")).toEqual({ data: ["thread"] });
    expect(reads).toBe(2);
  } finally {
    await f.close();
  }
});

test("a lost turn acknowledgement never causes the input to be sent again", async () => {
  let inputs = 0;
  const f = await fixture((_message, socket) => {
    inputs++;
    socket.terminate();
  });
  try {
    await expect(
      f.bridge.request("turn/start", { threadId: "A", input: [{ type: "text", text: "Once" }] }),
    ).rejects.toMatchObject({ code: "codex_disconnected" });
    await Bun.sleep(1100);
    expect(inputs).toBe(1);
    expect(f.bridge.connected).toBe(true);
  } finally {
    await f.close();
  }
});

test("a repeatedly failing read stops after one recovery attempt", async () => {
  let reads = 0;
  const f = await fixture((_message, socket) => {
    reads++;
    socket.terminate();
  });
  try {
    await expect(f.bridge.request("thread/list")).rejects.toMatchObject({ code: "codex_disconnected" });
    expect(reads).toBe(2);
  } finally {
    await f.close();
  }
});

test("an oversized response is reported without repeating the same oversized query", async () => {
  let reads = 0;
  const f = await fixture((_message, socket) => {
    reads++;
    socket.close(1009, "Message too big");
  });
  try {
    await expect(f.bridge.request("thread/read", { threadId: "large", includeTurns: true })).rejects.toMatchObject({
      code: "codex_response_too_large",
    });
    expect(reads).toBe(1);
  } finally {
    await f.close();
  }
});

test("an isolated process startup failure rejects waiting callers without an unhandled child error", async () => {
  const directory = mkdtempSync(join(tmpdir(), "panda-missing-engine-"));
  let stopping = false;
  const bridge = createCodexBridge({
    connection: { mode: "isolated" },
    defaultCwd: join(directory, "missing"),
    clientInfo: { name: "missing_engine_test", title: "Missing engine test", version: "1" },
    isShuttingDown: () => stopping,
    onMessage() {},
    onConnected() {},
    onDisconnected() {},
  });
  try {
    await expect(bridge.request("modelProvider/capabilities/read", {})).rejects.toMatchObject({ code: "ENOENT" });
    expect(bridge.connected).toBe(false);
  } finally {
    stopping = true;
    bridge.cancelRestart();
    bridge.rejectPending(Error("Test closed"));
    bridge.terminate();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("the shared transport delivers continuation frames as one UTF-8 input", async () => {
  const input = [{ type: "text", text: "檔🙂".repeat(160000) }];
  let turns = 0;
  let received: unknown;
  const f = await fixture((message, socket) => {
    turns++;
    received = message.params?.input;
    socket.send(JSON.stringify({ id: message.id, result: { accepted: true } }));
  });
  try {
    expect(await f.bridge.request("turn/start", { threadId: "A", input })).toEqual({ accepted: true });
    expect(turns).toBe(1);
    expect(received).toEqual(input);
  } finally {
    await f.close();
  }
});

test("an isolated leader can exit before the last complete response and notification drain", async () => {
  const directory = mkdtempSync(join(tmpdir(), "panda-codex-drain-"));
  const pidFile = join(directory, "leader.pid"),
    release = join(directory, "release"),
    childSource = `
      const path = ${JSON.stringify(release)};
      const fs = require("node:fs");
      const until = Date.now() + 1200;
      while (!fs.existsSync(path) && Date.now() < until) await Bun.sleep(5);
      if (fs.existsSync(path)) {
        console.log(JSON.stringify({ id: Number(process.argv.at(-1)), result: { label: "尾端" } }));
        console.log(JSON.stringify({ method: "thread/status/changed", params: { threadId: "tail" } }));
      }
    `;
  writeFileSync(
    join(directory, "codex"),
    `#!${process.execPath}
      import { spawn } from "node:child_process";
      import { writeFileSync } from "node:fs";
      import { createInterface } from "node:readline";
      for await (const line of createInterface({ input: process.stdin })) {
        const input = JSON.parse(line);
        if (input.method === "initialize") console.log(JSON.stringify({ id: input.id, result: {} }));
        if (input.method === "thread/list") {
          spawn(${JSON.stringify(process.execPath)}, ["--eval", ${JSON.stringify(childSource)}, "--", String(input.id)], {
            stdio: ["ignore", "inherit", "ignore"],
          }).unref();
          writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
          process.exit(0);
        }
      }
    `,
    { mode: 0o700 },
  );
  let stopping = false;
  const events: string[] = [];
  const disconnected = Promise.withResolvers<void>();
  const bridge = createCodexBridge({
    connection: { mode: "isolated" },
    defaultCwd: directory,
    processEnvironment: { PATH: directory + ":" + process.env.PATH },
    clientInfo: { name: "drain_fixture", title: "Drain fixture", version: "1" },
    isShuttingDown: () => stopping,
    onMessage(message) {
      if (message.method) events.push(message.method);
    },
    onConnected() {
      events.push("ready");
    },
    onDisconnected() {
      events.push("disconnected");
      disconnected.resolve();
    },
  });
  const result = bridge.request("thread/list");
  void result.catch(() => {});
  try {
    const until = Date.now() + 2500;
    while (!existsSync(pidFile) && Date.now() < until) await Bun.sleep(5);
    const pid = Number(readFileSync(pidFile, "utf8"));
    let leaderExited = false;
    while (Date.now() < until) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        leaderExited = true;
        break;
      }
      await Bun.sleep(5);
    }
    expect(leaderExited).toBe(true);
    await Bun.sleep(20);
    expect(events).toEqual(["ready"]);
    expect(() => bridge.sendRaw({ method: "thread/read" })).toThrow("Codex app-server disconnected");
    writeFileSync(release, "");
    expect(await result).toEqual({ label: "尾端" });
    await disconnected.promise;
    expect(events).toEqual(["ready", "thread/status/changed", "disconnected"]);
  } finally {
    stopping = true;
    bridge.cancelRestart();
    bridge.rejectPending(new Error("Fixture closed"));
    bridge.terminate();
    rmSync(directory, { recursive: true, force: true });
  }
}, 7000);
