import { expect, test } from "bun:test";
import type { MySQLPublicationRepository } from "../../src/server/delivery/mysql-repository.js";
import { MySQLPublicationWorker, PublicationWorker } from "../../src/server/delivery/worker.js";
import { maintainPublicationLease } from "../../src/server/delivery/worker-loop.js";
import type { SitePublication, PublicationReceipt } from "../../src/shared/delivery/contracts.js";
import type { PublicationLease } from "../../src/server/delivery/storage/lease-contract.js";
import type { SitePublicationJobs, NativeSitePublicationJobs } from "../../src/server/delivery/site-storage-port.js";
import type { SiteDeliveryAdapter } from "../../src/server/delivery/ports.js";
import { DeliveryError, PublicationEffectError } from "../../src/server/delivery/errors.js";
import { digest } from "../../src/server/delivery/digest.js";
import type { MySQLWorkflowRepository } from "../../src/server/delivery/storage/mysql-workflows.js";
import { MySQLWorkflowWorker } from "../../src/server/delivery/workflows/mysql-worker.js";

test("native workers release claims acquired during shutdown before authorizing or executing effects", async () => {
  for (const kind of ["site", "workflow"] as const) {
    let enter!: () => void,
      release!: () => void,
      executions = 0,
      released = 0;
    const entered = new Promise<void>((resolve) => {
        enter = resolve;
      }),
      held = new Promise<void>((resolve) => {
        release = resolve;
      }),
      lease = { id: "claim", owner: "worker", fence: 1, resumed: false, checkOnly: false, cleanup: false };
    const leases = {
      async acquire() {
        enter();
        await held;
        return lease;
      },
      async release(value: typeof lease) {
        expect(value).toEqual(lease);
        released++;
      },
    };
    const execute = async (): Promise<never> => {
      executions++;
      throw Error("stopped worker executed");
    };
    const worker =
      kind === "site"
        ? new MySQLPublicationWorker(
            {
              expire: async () => {},
              acquire: leases.acquire,
              releaseLease: leases.release,
            } as unknown as MySQLPublicationRepository,
            () => {
              throw Error("stopped worker created adapter");
            },
            execute,
            () => {},
          )
        : new MySQLWorkflowWorker(
            { leases } as unknown as MySQLWorkflowRepository,
            { authorize: execute, execute },
            () => {},
          );
    worker.wake();
    await entered;
    const stopping = worker.stop();
    release();
    await stopping;
    expect(released).toBe(1);
    expect(executions).toBe(0);
  }
});

function siteWorkerFixture(mode: "sqlite" | "mysql", options: Partial<PublicationLease> = {}, metadataFailure?: Error) {
  const events: string[] = [];
  const reports: string[] = [];
  const body = Buffer.from("Fixture");
  const artifact = {
    protocol: 1 as const,
    files: [{ path: "index.html", data: body.toString("base64"), sha256: digest(body) }],
    bytes: body.length,
  };
  const site: SitePublication = {
    plan: {
      id: "site",
      projectId: "project",
      spaceId: "space",
      buildId: "build",
      connectionId: "target",
      connectionVersion: 1,
      connection: {
        id: "target",
        projectId: "project",
        name: "Target",
        publicUrl: "https://example.test/",
        connector: "local-site",
        root: "local",
        directory: "site",
        version: 1,
        enabled: true,
        createdAt: 0,
        updatedAt: 0,
      },
      build: {
        id: "build",
        site: { title: "Test", url: "https://example.test", basePath: "/", locale: "en" },
        engine: "hexo",
        inputHash: digest("input"),
        sources: [],
        image: null,
      },
      fingerprint: digest("plan"),
      fileCount: 1,
      outputBytes: body.length,
      servedPath: "/site/current",
      createdAt: 0,
      expiresAt: 10000,
    },
    job: { id: "site", phase: "running", step: "staging", updatedAt: 0, error: null, receipt: null },
  };
  const receipt: PublicationReceipt = {
    verification: "local-files",
    releaseId: "site-release",
    fingerprint: site.plan.fingerprint,
    publicUrl: site.plan.connection.publicUrl,
    servedPath: site.plan.servedPath,
    previousRelease: null,
    publishedAt: 1,
  };
  const lease: PublicationLease = {
    id: "site",
    owner: "worker",
    fence: 1,
    checkOnly: false,
    cleanup: false,
    resumed: false,
    ...options,
  };
  let claimed = false;
  const store: SitePublicationJobs = {
    expire() {},
    acquire() {
      if (claimed) return null;
      claimed = true;
      return lease;
    },
    get() {
      if (metadataFailure) throw metadataFailure;
      return site;
    },
    owner: () => "owner",
    snapshot: () => artifact,
    guard(_lease, work) {
      events.push("guard-enter");
      try {
        return work();
      } finally {
        events.push("guard-commit");
      }
    },
    step(_lease, step) {
      events.push(step);
    },
    remoteIntent() {
      events.push("intent");
      return 1;
    },
    remoteAcknowledged() {
      events.push("ack");
    },
    finish(_lease, phase, published, error) {
      events.push(phase);
      site.job = { ...site.job, phase, receipt: published, error };
      return site;
    },
  };
  const native: NativeSitePublicationJobs = {
    async expire() {},
    async acquire() {
      return store.acquire();
    },
    async releaseLease() {},
    async get(id) {
      return store.get(id);
    },
    async owner(id) {
      return store.owner(id);
    },
    async snapshot(id) {
      return store.snapshot(id);
    },
    async guard(_lease, work) {
      events.push("guard-enter");
      const result = await work();
      await Promise.resolve();
      events.push("guard-commit");
      return result;
    },
    async step(...args) {
      return store.step(...args);
    },
    async remoteIntent(...args) {
      return store.remoteIntent(...args);
    },
    async remoteAcknowledged(...args) {
      return store.remoteAcknowledged(...args);
    },
    async finish(...args) {
      return store.finish(...args);
    },
  };
  const makeWorker = (adapter: SiteDeliveryAdapter, check = () => {}) => {
    const report = (code: string) => reports.push(code);
    const authorize = async () => check;
    return mode === "sqlite"
      ? new PublicationWorker(store, () => adapter, authorize, report)
      : new MySQLPublicationWorker(native, () => adapter, authorize, report);
  };
  return {
    events,
    reports,
    site,
    receipt,
    makeWorker,
    get claimed() {
      return claimed;
    },
  };
}

test("site workers retain the same order of authorization, durable remote intent and acknowledgement", async () => {
  for (const mode of ["sqlite", "mysql"] as const) {
    const f = siteWorkerFixture(mode);
    const worker = f.makeWorker(
      {
        reconcile: async () => {
          throw Error("Unexpected inspection");
        },
        deliver: async (_plan, _artifact, gate) => {
          await gate.run("staging", () => f.events.push("local"));
          await gate.remote("activating", "switch", async () => f.events.push("network"));
          return f.receipt;
        },
      },
      () => f.events.push("authorize"),
    );
    try {
      worker.wake();
      expect(f.claimed).toBe(mode === "sqlite");
      await worker.idle();
      expect(f.events).toEqual([
        "authorize",
        "staging",
        "guard-enter",
        "authorize",
        "local",
        "guard-commit",
        "guard-enter",
        "authorize",
        "activating",
        "intent",
        "guard-commit",
        "network",
        "ack",
        "published",
      ]);
      expect(f.site.job.receipt).toEqual(f.receipt);
      expect(f.reports).toEqual([]);
    } finally {
      await worker.stop();
    }
  }
});

test("site workers preserve backend-specific recovery uncertainty and respect explicit outcomes", async () => {
  for (const mode of ["sqlite", "mysql"] as const) {
    for (const [failure, expected] of [
      [new DeliveryError("revoked", 404), mode === "sqlite" ? "failed" : "needsAttention"],
      [new PublicationEffectError("unchanged", "unchanged"), "failed"],
      [new DeliveryError("leaseLost", 409), "running"],
    ] as const) {
      const f = siteWorkerFixture(mode, { resumed: true });
      const worker = f.makeWorker({
        reconcile: async () => {
          throw Error("Unexpected inspection");
        },
        deliver: async () => {
          throw failure;
        },
      });
      try {
        worker.wake();
        await worker.idle();
        expect(f.site.job.phase).toBe(expected);
        expect(f.site.job.error).toBe(expected === "running" ? null : failure.code);
        expect(f.reports).toEqual([]);
      } finally {
        await worker.stop();
      }
    }
  }
});

test("resumed SFTP cleanup is inspection only after a possibly dispatched switch", async () => {
  for (const mode of ["sqlite", "mysql"] as const) {
    const f = siteWorkerFixture(mode, { resumed: true, checkOnly: true, cleanup: true });
    const worker = f.makeWorker({
      recovery: "inspect-only",
      async reconcile() {
        f.events.push("inspect");
        return null;
      },
      async recover() {
        throw Error("A resumed worker must not clean up");
      },
      async deliver() {
        throw Error("A resumed worker must not deliver");
      },
    });
    try {
      worker.wake();
      await worker.idle();
      expect(f.events).toEqual(["inspect", "needsAttention"]);
      expect(f.site.job.error).toBe("outcomeUnknown");
    } finally {
      await worker.stop();
    }
  }
});

test("the native site worker keeps one busy wake and idle waits for it", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let expires = 0;
  let claims = 0;
  const worker = new MySQLPublicationWorker(
    {
      async expire() {
        expires++;
      },
      async acquire() {
        claims++;
        if (claims === 1) {
          entered.resolve();
          await release.promise;
        }
        return null;
      },
    } as NativeSitePublicationJobs,
    () => {
      throw Error("No work was claimed");
    },
    async () => () => {},
    (code) => {
      throw Error(code);
    },
  );
  try {
    worker.wake();
    await entered.promise;
    worker.wake();
    worker.wake();
    release.resolve();
    await worker.idle();
    expect(expires).toBe(2);
    expect(claims).toBe(2);
  } finally {
    release.resolve();
    await worker.stop();
  }
});

test("site metadata failures stay outside the SQLite lease and inside the native lease", async () => {
  for (const mode of ["sqlite", "mysql"] as const) {
    const f = siteWorkerFixture(mode, { resumed: true }, new Error("metadata unavailable"));
    const noExecution = async () => {
      throw new Error("Missing metadata cannot be executed");
    };
    const worker = f.makeWorker({ deliver: noExecution, reconcile: noExecution });
    try {
      worker.wake();
      await worker.idle();
      expect(f.site.job.phase).toBe(mode === "sqlite" ? "running" : "needsAttention");
      expect(f.reports).toEqual(mode === "sqlite" ? ["workerUnavailable"] : []);
    } finally {
      await worker.stop();
    }
  }
});

test("heartbeats retain the selected failure policy and shutdown awaits an in-flight renewal", async () => {
  const realInterval = globalThis.setInterval;
  let tick = () => {};
  globalThis.setInterval = ((callback: () => void, delay?: number) => {
    expect(delay).toBe(15000);
    tick = callback;
    const handle = realInterval(() => {}, 15000);
    clearInterval(handle);
    return handle;
  }) as typeof setInterval;
  try {
    for (const finishPendingOnFailure of [false, true]) {
      const first = Promise.withResolvers<void>();
      let attempts = 0;
      const stop = maintainPublicationLease(
        () => (++attempts === 1 ? first.promise : undefined),
        finishPendingOnFailure,
      );
      try {
        tick();
        tick();
        first.reject(new Error("renewal failed"));
        await Bun.sleep(0);
        expect(attempts).toBe(finishPendingOnFailure ? 2 : 1);
      } finally {
        first.resolve();
        await stop();
      }
    }
    const current = Promise.withResolvers<void>();
    let finished = false;
    const stop = maintainPublicationLease(() => current.promise);
    tick();
    const stopping = stop()?.then(() => {
      finished = true;
    });
    try {
      await Promise.resolve();
      expect(finished).toBe(false);
    } finally {
      current.resolve();
      await stopping;
    }
    expect(finished).toBe(true);
  } finally {
    globalThis.setInterval = realInterval;
  }
});
