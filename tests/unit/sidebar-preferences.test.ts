import { createSessionState } from "../../src/client/application/session-state.js";
import { createStateFixture } from "../support/state-fixture.js";
import { createI18nRuntime } from "../../src/shared/i18n/runtime.js";
const english = createI18nRuntime().t;
import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { createThreadSidebar } from "../../src/client/sidebar/controller.js";
import { createSidebarSessionBrowser } from "../../src/client/sidebar/browser.js";
import { STORAGE_KEYS } from "../../src/client/core/storage.js";
import type { DirectoryEntry } from "../../src/shared/engine/session-discovery.js";

async function withSidebarDocument(run: (dom: JSDOM) => Promise<void>) {
  const dom = new JSDOM(readFileSync(new URL("../../public/index.html", import.meta.url), "utf8"), {
    url: "https://fixture.example",
  });
  const globals = [
    "document",
    "window",
    "localStorage",
    "AbortController",
    "Element",
    "HTMLElement",
    "Node",
    "addEventListener",
    "removeEventListener",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "CSS",
    "innerWidth",
    "innerHeight",
  ];
  const previous = new Map(globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  try {
    for (const key of globals)
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value:
          key === "CSS"
            ? { escape: (value) => String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => "\\" + char) }
            : key === "requestAnimationFrame"
              ? () => 0
              : key === "cancelAnimationFrame"
                ? () => {}
                : typeof dom.window[key] === "function"
                  ? dom.window[key].bind(dom.window)
                  : dom.window[key],
      });
    await run(dom);
  } finally {
    for (const key of globals) {
      const value = previous.get(key);
      if (value) Object.defineProperty(globalThis, key, value);
      else delete globalThis[key];
    }
    dom.window.close();
  }
}

test("folder sidebar sorting, pagination and pin persistence are independent of session activity", async () => {
  await withSidebarDocument(async (dom) => {
    const threads = Array.from({ length: 12 }, (_, i) => ({
      id: "page-" + i,
      name: "Session " + i,
      cwd: "/projects/recent",
      updatedAt: 1000 - i,
    }));
    threads.push({ id: "older", name: "Older", cwd: "/projects/older", updatedAt: 100 });
    const scope = createStateFixture({
      threads,
      active: threads[0],
      config: { home: "/home" },
      projectless: false,
      workspaceContext: null,
    });
    const state = scope.state;
    const sessions = createSessionState(scope);
    const create = () =>
      createThreadSidebar({
        sessions,
        state,
        t: english,
        display: {
          escapeHtml: String,
          shortPath: (path) => path || "",
          titleOf: (thread) => thread.name || thread.id,
          updateThreadRowMeta: () => {},
        },
        layout: { mobileSidebarEnabled: () => false, setSidebarOpen: () => {} },
        navigation: { openThread: async () => true, startNewTask: () => {} },
        workspace: { setProjectless: () => {}, setWorkspace: () => {} },
        commands: {
          submitNativeSlashCommand: async () => {},
          deleteSession: async () => {},
          cleanupDeletedSession: () => {},
          removeCachedConversation: async () => {},
          refreshThreadList: async () => {},
        },
        notices: {
          getToastProject: () => null,
          toast: () => {},
          dismissToast: () => {},
          addPersistentError: () => {},
          removePersistentError: () => {},
        },
        visibility: {
          read: async () => ({ revision: 0, hiddenProjects: {} }),
          write: async () => ({ revision: 1, hiddenProjects: {} }),
        },
      });
    dom.window.localStorage.setItem(STORAGE_KEYS.sidebarProjectExpansion, "null");
    const sidebar = create();
    await sidebar.loadProjectVisibility();
    const order = () =>
      [...dom.window.document.querySelectorAll('.sidebar-project-group:not([data-project="__pinned__"])')].map(
        (node) => node.dataset.project,
      );
    const recent = () => dom.window.document.querySelector('[data-project="/projects/recent"]');
    expect(order()).toEqual(["/projects/older", "/projects/recent"]);
    expect(recent().querySelectorAll(".thread-item").length).toBe(5);
    scope.mutations.edit("threads", (draft) => {
      draft[0].updatedAt = 9999999999;
    });
    sidebar.renderThreads();
    expect(order()).toEqual(["/projects/older", "/projects/recent"]);
    const expanded = recent().querySelector(".sidebar-project-row").getAttribute("aria-expanded");
    sidebar.toggleProjectPinned("/projects/recent");
    expect(order()).toEqual(["/projects/recent", "/projects/older"]);
    expect(recent().querySelector(".sidebar-project-row").getAttribute("aria-expanded")).toBe(expanded);
    recent().querySelector(".sidebar-sessions-more").click();
    expect(recent().querySelectorAll(".thread-item").length).toBe(10);
    recent().querySelector(".sidebar-sessions-more").click();
    expect(recent().querySelectorAll(".thread-item").length).toBe(12);
    expect(recent().querySelector(".sidebar-sessions-more")).toBeNull();
    recent().querySelector(".thread-options").click();
    [...dom.window.document.querySelectorAll('[role="menuitem"]')]
      .find((node) => node.textContent === "Pin session")
      .click();
    const pinned = () => dom.window.document.querySelector('[data-project="__pinned__"]');
    expect([...pinned().querySelectorAll(".thread-item")].map((node) => node.dataset.id)).toEqual(["page-0"]);
    expect(JSON.parse(dom.window.localStorage.getItem("panda-force-sidebar-pinned-threads"))).toEqual(["page-0"]);
    pinned().querySelector(".thread-options").click();
    [...dom.window.document.querySelectorAll('[role="menuitem"]')]
      .find((node) => node.textContent === "Unpin session")
      .click();
    expect(pinned().querySelector(".sidebar-pinned-empty").textContent).toBe("No pinned sessions");
    const restored = create();
    await restored.loadProjectVisibility();
    expect(restored.isProjectPinned("/projects/recent")).toBe(true);
    expect(order()).toEqual(["/projects/recent", "/projects/older"]);
  });
});

test("an obsolete or detached directory read cannot set the sidebar failure state", async () => {
  await withSidebarDocument(async (dom) => {
    dom.window.localStorage.setItem(STORAGE_KEYS.sidebarUnassignedView, "folders");
    const host = document.createElement("section");
    document.body.append(host);
    const reads: PromiseWithResolvers<readonly DirectoryEntry[]>[] = [];
    const errors: unknown[] = [];
    let revision = 0;
    const browser = createSidebarSessionBrowser({
      catalog: {
        get revision() {
          return revision;
        },
        historyRevision: 0,
        directoryIndex: {
          read() {
            const deferred = Promise.withResolvers<readonly DirectoryEntry[]>();
            reads.push(deferred);
            return deferred.promise;
          },
          invalidate() {},
        },
        history: async () => ({ sessions: [], nextCursor: null }),
        projectForSession: () => undefined,
        wasHistorySessionRemoved: () => false,
      },
      t: english,
      directoryRoots: () => undefined,
      appendRows: () => {},
      onError: (error) => errors.push(error),
    });
    browser.render(host, []);
    expect(reads).toHaveLength(1);
    revision++;
    browser.render(host, []);
    expect(reads).toHaveLength(2);
    reads[0]!.reject(new Error("obsolete"));
    await Promise.resolve();
    expect(errors).toEqual([]);
    expect(host.querySelector(".sidebar-sessions-more")).toBeNull();
    reads[1]!.resolve([{ path: "/current", count: 1 }]);
    await Promise.resolve();
    expect(host.querySelector('[data-session-directory="/current"]')).not.toBeNull();

    revision++;
    browser.render(host, []);
    expect(reads).toHaveLength(3);
    browser.detach();
    reads[2]!.reject(new Error("detached"));
    await Promise.resolve();
    expect(errors).toEqual([]);
  });
});
