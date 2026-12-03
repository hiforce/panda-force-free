import { expect, test } from "bun:test";
import { CreationRunner } from "../../src/server/creation/runtime/runner.js";
import type { CreationClaim, CreationScheduling } from "../../src/server/creation/runtime/contracts.js";
import { CreationError } from "../../src/server/creation/contracts.js";
import { CreationRunOutcome } from "../../src/server/creation/runtime/run-outcome.js";
import type { CreationOutputs } from "../../src/server/creation/outputs.js";

for (const outcome of ["empty", "unavailable"]) {
  test(`a creation queue that is ${outcome} yields until the next scheduled check`, async () => {
    let claims = 0;
    let available = outcome === "empty";
    const first = Promise.withResolvers<void>();
    const retry = Promise.withResolvers<void>();
    const failure = new Error("temporary storage disconnect");
    const diagnostics: unknown[] = [];
    const queue: CreationScheduling = {
      claim: async () => {
        claims++;
        if (claims === 1) first.resolve();
        else retry.resolve();
        if (!available) throw failure;
        return null;
      },
      release: async () => true,
      fail: async () => true,
      reply: async () => true,
      nextOutput: async () => null,
    };
    const runner = new CreationRunner(
      queue,
      {
        run: async () => {
          throw new Error("unexpected worker");
        },
      },
      {
        reconcile: async () => {
          throw new Error("unexpected recovery");
        },
      },
      (stage, error) => diagnostics.push([stage, error]),
    );
    runner.start();
    try {
      await first.promise;
      await Bun.sleep(50);
      expect(claims).toBe(1);
      expect(diagnostics).toEqual(outcome === "unavailable" ? [["schedule", failure]] : []);
      // The periodic check still runs after an idle or failed claim.
      available = true;
      await retry.promise;
      expect(claims).toBe(2);
    } finally {
      await runner.stop();
    }
  });
}

test("a wake during an empty claim still delivers newly submitted work promptly", async () => {
  const entered = Promise.withResolvers<void>();
  const firstClaim = Promise.withResolvers<null>();
  const running = Promise.withResolvers<void>();
  const lease = { owner: "owner", taskId: "task", generation: 1, token: "token" };
  let claims = 0;
  const runner = new CreationRunner(
    {
      claim: async () => {
        claims++;
        if (claims === 1) {
          entered.resolve();
          return firstClaim.promise;
        }
        return claims === 2 ? { lease, task: {} as CreationClaim["task"] } : null;
      },
      release: async () => true,
      fail: async () => true,
      reply: async () => true,
      nextOutput: async () => null,
    },
    {
      run: async (_claim, signal, permit) => {
        try {
          running.resolve();
          if (!signal.aborted)
            await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
        } finally {
          permit.close();
        }
      },
    },
    {
      reconcile: async () => {
        throw new Error("unexpected recovery");
      },
    },
    (_stage, error) => {
      throw error;
    },
    Date.now,
    1,
  );
  runner.start();
  try {
    await entered.promise;
    const submittedAt = performance.now();
    runner.wake();
    firstClaim.resolve(null);
    await running.promise;
    expect(performance.now() - submittedAt).toBeLessThan(750);
    expect(claims).toBe(2);
  } finally {
    firstClaim.resolve(null);
    await runner.stop();
  }
});

test("a creation claim arriving after shutdown is released without starting a worker", async () => {
  let resolveClaim!: (claim: CreationClaim | null) => void,
    entered!: () => void,
    runs = 0,
    releases = 0;
  const claiming = new Promise<void>((resolve) => {
      entered = resolve;
    }),
    pending = new Promise<CreationClaim | null>((resolve) => {
      resolveClaim = resolve;
    }),
    lease = { owner: "owner", taskId: "task", generation: 1, token: "token" };
  const queue: CreationScheduling = {
    claim: async () => {
      entered();
      return pending;
    },
    release: async (value) => {
      expect(value).toEqual(lease);
      releases++;
      return true;
    },
    fail: async () => true,
    reply: async () => true,
    nextOutput: async () => null,
  };
  const worker = {
      run: async () => {
        runs++;
      },
    },
    outputs = {
      reconcile: async () => {
        throw Error("unexpected recovery");
      },
    } as unknown as Pick<CreationOutputs, "reconcile">,
    errors: unknown[] = [];
  const runner = new CreationRunner(
    queue,
    worker,
    outputs,
    (_stage, error) => errors.push(error),
    () => 10000,
    1,
  );
  runner.start();
  await claiming;
  const stopped = runner.stop();
  resolveClaim({ lease, task: {} as CreationClaim["task"] });
  await stopped;
  expect(releases).toBe(1);
  expect(runs).toBe(0);
  expect(errors).toEqual([]);
});

test("an asynchronous completion failure records a recoverable output failure after the native artifact is admitted", async () => {
  const { CreationOutputs } = await import("../../src/server/creation/outputs.js");
  let failed = false;
  const task = { spec: {}, artifact: null, outputDigest: "digest", state: "committing" },
    tasks = {
      get: async () => task,
      complete: async () => {
        throw Error("metadata unavailable");
      },
      outputFailure: async () => {
        failed = true;
      },
    } as unknown as import("../../src/server/creation/ports.js").CreationOutputTasks;
  const outputs = new CreationOutputs(
    tasks,
    { stage: async () => "" },
    { commit: async () => ({}) as import("../../src/server/creation/contracts.js").CreationArtifact },
  );
  await expect(outputs.reconcile("owner", "task")).rejects.toThrow("metadata unavailable");
  expect(failed).toBe(true);
});

test("an uncertain reply settlement is reported without writing a second terminal state", async () => {
  const signal = new AbortController().signal;
  const lostReceipt = new Error("storage receipt lost");
  const writes: string[] = [];
  const outcome = new CreationRunOutcome(
    { get: async () => ({ artifact: null, outputDigest: null }) },
    {
      release: async () => {
        writes.push("released");
        return true;
      },
      fail: async () => {
        writes.push("failed");
        return true;
      },
      reply: async () => {
        writes.push("replied");
        throw lostReceipt;
      },
    },
    async () => {},
    () => 10000,
  );
  const lease = { owner: "owner", taskId: "task", generation: 1, token: "token" };
  await expect(
    outcome.complete(lease, "project", signal, signal, { status: "completed", reply: "Result" }, async () => {}),
  ).rejects.toBe(lostReceipt);
  expect(writes).toEqual(["replied"]);
});

test("shutdown while flushing a reply releases the original lease before settlement", async () => {
  const shutdown = new AbortController();
  const writes: string[] = [];
  const outcome = new CreationRunOutcome(
    { get: async () => ({ artifact: null, outputDigest: null }) },
    {
      release: async () => {
        writes.push("released");
        return true;
      },
      fail: async () => {
        writes.push("failed");
        return true;
      },
      reply: async () => {
        writes.push("replied");
        return true;
      },
    },
    async () => {},
    () => 10000,
  );
  const lease = { owner: "owner", taskId: "task", generation: 1, token: "token" };
  await outcome.complete(
    lease,
    "project",
    shutdown.signal,
    shutdown.signal,
    { status: "completed", reply: "Result" },
    async () => {
      shutdown.abort();
    },
  );
  expect(writes).toEqual(["released"]);
});

test("a lost lease cannot be failed by either binding or heartbeat, while a heartbeat transport error is interrupted", async () => {
  const parent = new AbortController().signal;
  const heartbeat = new AbortController();
  const failures: string[] = [];
  const outcome = new CreationRunOutcome(
    { get: async () => ({ artifact: null, outputDigest: null }) },
    {
      release: async () => {
        throw new Error("unexpected release");
      },
      fail: async (_lease, code) => {
        failures.push(code);
        return true;
      },
      reply: async () => {
        throw new Error("unexpected reply");
      },
    },
    async () => {},
    () => 10000,
  );
  const lease = { owner: "owner", taskId: "task", generation: 1, token: "token" };
  const lost = new CreationError("leaseLost");
  await outcome.engineFailed(lease, parent, heartbeat.signal, lost);
  heartbeat.abort(lost);
  await outcome.complete(
    lease,
    "project",
    parent,
    heartbeat.signal,
    { status: "completed", reply: undefined },
    async () => {},
  );
  expect(failures).toEqual([]);

  const disconnect = new AbortController();
  const error = new Error("temporary storage disconnect");
  disconnect.abort(error);
  await outcome.engineFailed(lease, parent, disconnect.signal, error);
  expect(failures).toEqual(["interrupted"]);
});
