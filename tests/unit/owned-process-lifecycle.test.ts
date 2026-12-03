import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, test } from "bun:test";
import { OwnedProcessLifecycle, signalNativeProcess } from "../../src/server/processes/lifecycle.js";

async function spawned(source: string) {
  const child = spawn(process.execPath, ["-e", `${source}\nprocess.stdout.write('ready\\n')`], {
    detached: process.platform !== "win32",
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.stderr.resume();
  const closed = once(child, "close", { signal: AbortSignal.timeout(6000) });
  void closed.catch(() => {});
  try {
    await once(child.stdout, "data", { signal: AbortSignal.timeout(3000) });
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) signalNativeProcess(child, "SIGKILL");
    throw error;
  }
  return { child, closed };
}

test("the stdio owner lets an owned child exit normally through EOF", async () => {
  const { child, closed } = await spawned("process.stdin.resume(); process.stdin.on('end', () => process.exit(0));");
  await new OwnedProcessLifecycle(child).closeInput();
  expect(await closed).toEqual([0, null]);
});

test.skipIf(process.platform === "win32")(
  "disconnect escalates once when the local child ignores termination",
  async () => {
    const { child, closed } = await spawned("process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);");
    const lifecycle = new OwnedProcessLifecycle(child);
    try {
      lifecycle.interrupt();
      lifecycle.interrupt();
      expect(await closed).toEqual([null, "SIGKILL"]);
      lifecycle.interrupt();
    } finally {
      if (child.exitCode === null && child.signalCode === null) signalNativeProcess(child, "SIGKILL");
    }
  },
);

test.skipIf(process.platform === "win32")(
  "the stdio owner bounds shutdown when an owned child ignores EOF",
  async () => {
    const { child, closed } = await spawned("setInterval(() => {}, 1000);");
    try {
      await new OwnedProcessLifecycle(child).closeInput();
      expect(await closed).toEqual([null, "SIGKILL"]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) signalNativeProcess(child, "SIGKILL");
    }
  },
);

test.skipIf(process.platform === "win32")(
  "leader exit cannot end cleanup while its process group still holds the pipes",
  async () => {
    const descendant = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('ready');";
    const leader = `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}],
      { stdio: ['ignore', process.stdout, process.stderr] });
    process.on('SIGTERM', () => process.exit(0));
    setInterval(() => {}, 1000);
  `;
    const child = spawn(process.execPath, ["-e", leader], { detached: true, stdio: ["pipe", "pipe", "pipe"] });
    child.stderr.resume();
    const lifecycle = new OwnedProcessLifecycle(child),
      signal = AbortSignal.timeout(6000),
      closed = once(child, "close", { signal }),
      exited = once(child, "exit", { signal });
    void closed.catch(() => {});
    void exited.catch(() => {});
    try {
      await once(child.stdout, "data", { signal });
      lifecycle.interrupt();
      expect(await exited).toEqual([0, null]);
      const closing = lifecycle.closeInput();
      expect(lifecycle.closeInput()).toBe(closing);
      await closing;
      expect(await closed).toEqual([0, null]);
    } finally {
      lifecycle.interrupt();
      await lifecycle.closeInput();
    }
  },
);
