import { expect, test } from "bun:test";
import {
  closeApplicationStorage,
  drainApplicationBackground,
  startApplicationBackground,
  startApplicationIngress,
} from "../../src/server/application/lifecycle.js";

import { createApplicationShutdown } from "../../src/server/application/shutdown.js";

test("application shutdown drains dependents before their template sources or persistent stores", async () => {
  const events: string[] = [];
  const close = (name: string) => ({
      close: async () => {
        events.push(name);
      },
    }),
    start = (name: string) => ({
      start: () => {
        events.push(name);
      },
    }),
    stop = (name: string) => ({
      stop: () => {
        events.push(name);
      },
    });
  let release!: () => void;
  const wait = new Promise<void>((r) => {
    release = r;
  });
  const draining = drainApplicationBackground({
    cli: close("cli"),
    bots: close("bots"),
    search: close("search"),
    knowledge: close("knowledge"),
    creation: close("creation"),
    personal: close("personal"),
    publication: stop("publication"),
    editorial: stop("editorial"),
    previews: {
      close: async () => {
        events.push("preview-start");
        await wait;
        events.push("preview-end");
      },
    },
    samples: close("samples"),
    builds: close("builds"),
    themes: close("themes"),
    slides: close("slides"),
    sources: close("sources"),
    closeCreativeText: () => {
      events.push("creative");
    },
    closeMaterialText: () => {
      events.push("materials");
    },
  });
  await Bun.sleep(0);
  expect(events[0]).toBe("cli");
  expect(events).not.toContain("sources");
  expect(events).not.toContain("samples");
  release();
  await draining;
  expect(events.indexOf("creation")).toBeLessThan(events.indexOf("materials"));
  expect(events.indexOf("personal")).toBeLessThan(events.indexOf("materials"));
  expect(events.indexOf("preview-end")).toBeLessThan(events.indexOf("builds"));
  expect(events.indexOf("samples")).toBeLessThan(events.indexOf("themes"));
  expect(events.indexOf("slides")).toBeLessThan(events.indexOf("sources"));
  const storage: string[] = [];
  const store = (name: string) => ({
    close: () => {
      storage.push(name);
    },
  });
  await closeApplicationStorage({
    drainCatalog: async () => {
      storage.push("drain");
    },
    plugins: store("plugins"),
    skills: store("skills"),
    skillWorkspace: store("skillWorkspace"),
    gadgets: store("gadgets"),
    portable: store("portable"),
    documents: store("documents"),
    catalog: store("catalog"),
    accounts: store("accounts"),
    database: store("database"),
    cluster: {
      close: (release) => {
        expect(release).toBe(true);
        storage.push("cluster");
      },
    },
  });
  expect(storage).toEqual([
    "drain",
    "plugins",
    "skills",
    "skillWorkspace",
    "gadgets",
    "portable",
    "documents",
    "catalog",
    "accounts",
    "database",
    "cluster",
  ]);
  events.length = 0;
  startApplicationBackground({
    search: start("search"),
    editorial: start("editorial"),
    creation: start("creation"),
    knowledge: start("knowledge"),
    previews: start("previews"),
    goals: start("goals"),
  });
  startApplicationIngress({
    sources: start("sources"),
    themes: start("themes"),
    slides: start("slides"),
    samples: start("samples"),
  });
  expect(events).toEqual([
    "search",
    "editorial",
    "creation",
    "knowledge",
    "previews",
    "goals",
    "sources",
    "themes",
    "slides",
    "samples",
  ]);
});

function shutdownFixture() {
  const events: string[] = [];
  const background = Promise.withResolvers<void>();
  const conversations = Promise.withResolvers<void>();
  const storage = Promise.withResolvers<void>();
  const exited = Promise.withResolvers<number>();
  const shutdown = createApplicationShutdown(exited.resolve);
  const closed = { close() {} };
  const stopped = { stop() {} };
  let closeHttp: (() => void) | undefined;
  let activeRequests = 1;
  let engineStopped = false;

  shutdown.configure({
    stopAdmission: () => events.push("admission"),
    drainConversations() {
      events.push("conversations");
      return conversations.promise;
    },
    background: {
      cli: { close: () => background.promise },
      bots: closed,
      search: closed,
      knowledge: closed,
      creation: closed,
      personal: closed,
      publication: stopped,
      editorial: stopped,
      previews: closed,
      samples: closed,
      builds: closed,
      themes: closed,
      slides: closed,
      sources: closed,
      closeCreativeText() {},
      closeMaterialText() {},
    },
    storage: {
      drainCatalog: async () => {
        events.push("storage");
        await storage.promise;
      },
      plugins: closed,
      skills: closed,
      skillWorkspace: closed,
      gadgets: closed,
      portable: closed,
      documents: closed,
      catalog: closed,
      accounts: closed,
      database: { close: () => events.push("database") },
      cluster: {
        close(release) {
          expect(release).toBe(true);
          events.push("lease");
        },
      },
    },
    engine: {
      cancelRestart: () => events.push("cancelRestart"),
      rejectPending: () => events.push("rejectPending"),
      stop: (signal) => events.push(signal ?? "stopEngine"),
      fullyStopped: () => engineStopped,
    },
    closeConnections: () => events.push("connections"),
    activeRequests: () => activeRequests,
    server: {
      close(done) {
        closeHttp = done;
      },
    },
  });
  return {
    events,
    background,
    conversations,
    storage,
    exited: exited.promise,
    shutdown,
    closeHttp() {
      expect(closeHttp).toBeDefined();
      closeHttp?.();
    },
    completeRequest() {
      activeRequests = 0;
      shutdown.check();
    },
    disconnectEngine() {
      engineStopped = true;
      shutdown.check();
    },
  };
}

test("managed restart waits for HTTP, in-flight work, the native engine, and both background lifetimes", async () => {
  const fixture = shutdownFixture();
  const { events, background, conversations, storage, shutdown } = fixture;
  shutdown.restart();
  shutdown.stop();
  expect(shutdown.stopping()).toBe(true);
  expect(events).toEqual(["admission", "conversations", "cancelRestart", "rejectPending", "connections", "stopEngine"]);

  background.resolve();
  await Bun.sleep(0);
  expect(events).not.toContain("storage");
  conversations.resolve();
  await Bun.sleep(0);
  expect(events).not.toContain("storage");
  fixture.closeHttp();
  expect(events).not.toContain("storage");
  fixture.completeRequest();
  expect(events).not.toContain("storage");
  fixture.disconnectEngine();
  shutdown.check();
  expect(events.filter((event) => event === "storage")).toHaveLength(1);
  storage.resolve();
  expect(await fixture.exited).toBe(75);
  expect(events.slice(-3)).toEqual(["storage", "database", "lease"]);
});

test("a failed conversation drain forces a failed exit even while background work is pending", async () => {
  const fixture = shutdownFixture();
  fixture.shutdown.restart();
  fixture.closeHttp();
  fixture.completeRequest();
  fixture.disconnectEngine();
  fixture.conversations.reject(new Error("Fixture conversation drain failed"));
  expect(await fixture.exited).toBe(1);
  expect(fixture.events.at(-1)).toBe("SIGKILL");
  expect(fixture.events).not.toContain("storage");
}, 10_000);
