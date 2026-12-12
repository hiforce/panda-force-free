import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HarnessStdioTransport } from "../../src/server/harness/adapters/stdio.js";
import { managedCodexFactory } from "../../src/server/harness/codex-profile.js";
import { createCodexBridge } from "../../src/server/engines/codex-process.js";
import { captureNativeProcess, nativeProcessScratch } from "../../src/server/engines/native-process.js";
import type { EngineDriver } from "../../src/shared/engine/contracts.js";
import type { HarnessRuntime } from "../../src/shared/harness/contracts.js";

test("managed Codex publishes access-only settings in the process worker's shared scratch", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "pf-native-codex-")));
  const source = join(dir, "account");
  const scratch = join(dir, "shared");
  const state = join(dir, "state");
  const configuration = 'model = "fixture-model"\n';
  const credentials = {
    auth_mode: "chatgpt",
    tokens: {
      access_token: "fixture-access",
      id_token: "fixture-id",
      account_id: "fixture-account",
      refresh_token: "fixture-refresh",
    },
  };
  const driver = {
    execute() {
      throw Error("A valid account snapshot must not refresh the shared login");
    },
  } as unknown as EngineDriver;
  try {
    await mkdir(source);
    await mkdir(scratch, { mode: 0o700 });
    await writeFile(join(source, "config.toml"), configuration);
    await writeFile(join(source, "auth.json"), JSON.stringify(credentials), { mode: 0o600 });
    const factory = managedCodexFactory(state, driver, {
      CODEX_HOME: source,
      PANDA_FORCE_HARNESS_PROCESS_SOCKET: join(dir, "worker.sock"),
      PANDA_FORCE_HARNESS_PROCESS_SCRATCH: scratch,
    });
    const agent = await factory.create({ id: "codex" } as HarnessRuntime, {
      owner: "fixture",
      scopeId: "conversation",
      cwd: dir,
      persistentConversation: true,
    });
    try {
      const nativeRoot = join(state, "harness", "native", "codex");
      const [home] = await readdir(nativeRoot);
      const authFile = join(nativeRoot, home!, "auth.json");
      const configFile = join(nativeRoot, home!, "config.toml");
      expect(await realpath(authFile)).toStartWith(scratch + "/");
      expect(await realpath(configFile)).toStartWith(scratch + "/");
      expect((await stat(authFile)).mode & 0o777).toBe(0o600);
      expect(await readFile(configFile, "utf8")).toBe(configuration);
      expect(await Bun.file(authFile).json()).toEqual({
        ...credentials,
        tokens: { ...credentials.tokens, refresh_token: "" },
      });
    } finally {
      await agent.close();
    }
    expect(await readdir(scratch)).toEqual([]);
    expect(await Bun.file(join(source, "auth.json")).json()).toEqual(credentials);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a gateway configured for media cannot start a local Harness without its process worker", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pf-native-isolation-"));
  const marker = join(dir, "launched");
  const settings = {
    PANDA_FORCE_HARNESS_PROCESS_SOCKET: undefined,
    PANDA_FORCE_MEDIA_EXECUTOR_SOCKET: join(dir, "media.sock"),
    PANDA_FORCE_MEDIA_EXECUTOR_TOKEN_FILE: join(dir, "token"),
  };
  const original = Object.keys(settings).map((key) => [key, process.env[key]] as const);
  for (const [key, value] of Object.entries(settings)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const transport = new HarnessStdioTransport({
    command: process.execPath,
    args: ["-e", "await Bun.write(" + JSON.stringify(marker) + ", 'started');"],
    cwd: dir,
    env: {},
  });
  const codex = {
    defaultCwd: dir,
    clientInfo: { name: "fixture", title: "Fixture", version: "test" },
    isShuttingDown: () => false,
    onMessage() {},
    onConnected() {},
    onDisconnected() {},
  };
  try {
    await expect(transport.request("initialize", {}, 1000)).rejects.toMatchObject({
      code: "unavailable",
      dispatched: false,
    });
    await expect(nativeProcessScratch()).rejects.toThrow("A separate Harness process worker");
    expect(() => createCodexBridge({ ...codex, connection: { mode: "isolated" } })).toThrow(
      "A separate Harness process worker",
    );
    expect(() =>
      createCodexBridge({ ...codex, connection: { mode: "shared", socketPath: join(dir, "codex.sock") } }),
    ).not.toThrow();
    expect(await Bun.file(marker).exists()).toBe(false);
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await transport.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("native launches wait for the worker and keep gateway credentials off the wire", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pf-native-relay-"));
  const socketPath = join(dir, "worker.sock");
  const savedSocket = process.env.PANDA_FORCE_HARNESS_PROCESS_SOCKET;
  process.env.PANDA_FORCE_HARNESS_PROCESS_SOCKET = socketPath;
  const clients = new Set<Socket>();
  const relay = createServer((socket) => {
    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    socket.once("data", (data) => {
      expect(JSON.parse(data.toString())).toEqual({
        command: "fixture",
        args: ["stdio"],
        cwd: dir,
        env: { HOME: dir },
      });
      socket.write(Buffer.from([1]));
      socket.once("data", (request) => {
        const { id } = JSON.parse(request.toString());
        socket.write(JSON.stringify({ id, jsonrpc: "2.0", result: { model: "測試" } }) + "\n");
      });
    });
  });
  const plan = {
    command: "fixture",
    args: ["stdio"],
    cwd: dir,
    env: { HOME: dir, PANDA_FORCE_MEDIA_EXECUTOR_TOKEN: "not-a-real-secret", OPENAI_API_KEY: "not-a-real-key" },
  };
  const native = new HarnessStdioTransport(plan);
  try {
    await new Promise<void>((resolve) => relay.listen(socketPath, resolve));
    await expect(native.request("initialize", {}, 1000)).resolves.toEqual({ model: "測試" });
    await native.close();
    await new Promise<void>((resolve) => relay.close(() => resolve()));
    const disconnected = new HarnessStdioTransport(plan);
    await expect(disconnected.request("initialize", {}, 1000)).rejects.toMatchObject({
      code: "unavailable",
      dispatched: false,
    });
    await disconnected.close();
  } finally {
    if (savedSocket === undefined) delete process.env.PANDA_FORCE_HARNESS_PROCESS_SOCKET;
    else process.env.PANDA_FORCE_HARNESS_PROCESS_SOCKET = savedSocket;
    await native.close();
    for (const socket of clients) socket.destroy();
    if (relay.listening) await new Promise<void>((resolve) => relay.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("a finite native launch requires a complete exit-status receipt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pf-native-capture-"));
  const path = join(dir, "worker.sock");
  let truncate = false;
  const relay = createServer((socket) => {
    socket.once("data", (data) => {
      expect(JSON.parse(data.toString()).capture).toEqual({ inputBytes: 3, outputBytes: 64 });
      socket.write(Buffer.from([1]));
      socket.once("data", (input) => {
        expect(input.toString()).toBe("abc");
        socket.end(Buffer.from(truncate ? [0, 0, 0, 0, 3, 97] : [0, 0, 0, 0, 3, 97, 98, 99]));
      });
    });
  });
  try {
    await new Promise<void>((resolve) => relay.listen(path, resolve));
    const run = () =>
      captureNativeProcess(
        path,
        { command: "fixture", args: [], cwd: dir, env: {} },
        Buffer.from("abc"),
        64,
        AbortSignal.timeout(1000),
      );
    expect((await run()).toString()).toBe("abc");
    truncate = true;
    await expect(run()).rejects.toThrow("Harness capture did not complete");
  } finally {
    await new Promise<void>((resolve) => relay.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  }
});

test("the Codex transport initializes through the process relay and detaches without closing the listener", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pf-codex-relay-"));
  const path = join(directory, "worker.sock");
  const original = process.env.PANDA_FORCE_HARNESS_PROCESS_SOCKET;
  process.env.PANDA_FORCE_HARNESS_PROCESS_SOCKET = path;
  const clients = new Set<Socket>(),
    methods: string[] = [];
  let launch: unknown;
  const relayReady = Promise.withResolvers<void>();
  const server = createServer((socket) => {
    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf("\n");
      while (newline >= 0) {
        const message = JSON.parse(buffer.slice(0, newline));
        buffer = buffer.slice(newline + 1);
        if (!launch) {
          launch = message;
          relayReady.resolve();
        } else {
          methods.push(message.method);
          if (message.id !== undefined) {
            const response = Buffer.from(JSON.stringify({ id: message.id, result: { label: "測試" } }) + "\n");
            const split = response.indexOf(Buffer.from("測")) + 1;
            socket.write(response.subarray(0, split));
            socket.write(response.subarray(split));
          }
        }
        newline = buffer.indexOf("\n");
      }
    });
  });
  let stopping = false;
  const bridge = createCodexBridge({
    connection: { mode: "isolated" },
    defaultCwd: directory,
    processArguments: ["--fixture"],
    processEnvironment: { HOME: directory, OPENAI_API_KEY: "synthetic-fixture-key" },
    clientInfo: { name: "fixture", title: "Fixture", version: "1" },
    isShuttingDown: () => stopping,
    onMessage() {},
    onConnected() {},
    onDisconnected() {},
  });
  try {
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const request = bridge.request("thread/list");
    await relayReady.promise;
    expect(launch).toEqual({
      command: "codex",
      args: ["app-server", "--stdio", "--fixture"],
      cwd: directory,
      env: { HOME: directory },
    });
    expect(methods).toEqual([]);
    for (const socket of clients) socket.write(Buffer.from([1]));
    expect(await request).toEqual({ label: "測試" });
    expect(methods).toEqual(["initialize", "initialized", "thread/list"]);
    stopping = true;
    bridge.terminate();
    const deadline = Date.now() + 1000;
    while (!bridge.fullyStopped() && Date.now() < deadline) await Bun.sleep(10);
    expect(bridge.fullyStopped()).toBe(true);
    expect(server.listening).toBe(true);
  } finally {
    stopping = true;
    bridge.cancelRestart();
    bridge.rejectPending(new Error("Fixture closed"));
    bridge.terminate();
    for (const socket of clients) socket.destroy();
    if (server.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (original === undefined) delete process.env.PANDA_FORCE_HARNESS_PROCESS_SOCKET;
    else process.env.PANDA_FORCE_HARNESS_PROCESS_SOCKET = original;
    await rm(directory, { recursive: true, force: true });
  }
});
