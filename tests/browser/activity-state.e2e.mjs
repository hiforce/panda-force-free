import { artifact, createBrowserFixture, launchOptions } from "../support/browser-runtime.mjs";
const runtime = await createBrowserFixture();
const browser = await runtime.launchBrowser(launchOptions());
const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, colorScheme: "dark" });
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
page.on("console", (message) => {
  if (message.type() === "error" && !message.text().includes("404")) errors.push(message.text());
});
await page.goto(runtime.base, { waitUntil: "networkidle" });
await page.waitForFunction(() => globalThis.__pandaForceDebug);
const reasoning = await page.evaluate(() => {
  const api = globalThis.__pandaForceDebug,
    { state } = api;
  const reset = () => {
    for (const key of ["items", "turns", "activities", "activityItems", "dividers"])
      api.mutations.edit(key, (draft) => draft.clear());
    document.querySelector("#conversation").replaceChildren();
  };
  reset();
  (api.mutations.set("active", { id: "reasoning-thread", cwd: state.config.defaultCwd, source: "local" }),
    api.workbench.threadOpened(state.active.id));
  api.notify("item/reasoning/summaryPartAdded", {
    threadId: "reasoning-thread",
    turnId: "reasoning-turn",
    itemId: "reasoning-item",
    summaryIndex: 0,
  });
  const startedRow = document.querySelector('[data-item-id="reasoning-item"]');
  const started = {
    text: startedRow?.querySelector(".activity-name")?.textContent?.trim(),
    visible: !!startedRow && getComputedStyle(startedRow).display !== "none",
    hasLeadingIcon: !!startedRow?.querySelector(".activity-motion svg,.activity-command-icon svg"),
    role: startedRow?.getAttribute("role"),
  };
  api.notify("item/reasoning/summaryTextDelta", {
    threadId: "reasoning-thread",
    turnId: "reasoning-turn",
    itemId: "reasoning-item",
    summaryIndex: 0,
    delta: "Inspecting the source",
  });
  const streamingRow = document.querySelector('[data-item-id="reasoning-item"]'),
    streamingOutput = streamingRow?.nextElementSibling;
  const streaming = {
    text: streamingRow?.querySelector(".activity-name")?.textContent?.trim(),
    output: streamingOutput?.textContent?.trim(),
    outputVisible: streamingOutput && getComputedStyle(streamingOutput).display !== "none",
    expanded: streamingRow?.classList.contains("expanded"),
  };
  api.notify("item/completed", {
    threadId: "reasoning-thread",
    turnId: "reasoning-turn",
    item: { id: "reasoning-item", type: "reasoning", summary: ["Inspecting the source"] },
  });
  const completedRow = document.querySelector('[data-item-id="reasoning-item"]'),
    completedOutput = completedRow?.nextElementSibling;
  const completed = {
    text: completedRow?.querySelector(".activity-name")?.textContent?.trim(),
    hasLeadingIcon: !!completedRow?.querySelector(".activity-motion svg,.activity-command-icon svg"),
    hasChevron: !!completedRow?.querySelector(".activity-reasoning-chevron svg"),
    role: completedRow?.getAttribute("role"),
    expanded: completedRow?.getAttribute("aria-expanded"),
    outputHidden: completedOutput && getComputedStyle(completedOutput).display === "none",
  };
  return { started, streaming, completed };
});
const groupPersistence = await page.evaluate(() => {
  const api = globalThis.__pandaForceDebug,
    { state } = api;
  const reset = () => {
    for (const key of ["items", "turns", "activities", "activityItems", "dividers"])
      api.mutations.edit(key, (draft) => draft.clear());
    document.querySelector("#conversation").replaceChildren();
  };
  const replay = () => {
    api.notify("item/completed", {
      threadId: "persist-thread",
      turnId: "persist-turn",
      item: { id: "persist-command-1", type: "commandExecution", command: "bun test", aggregatedOutput: "ok" },
    });
    api.notify("item/completed", {
      threadId: "persist-thread",
      turnId: "persist-turn",
      item: { id: "persist-command-2", type: "commandExecution", command: "bun run check", aggregatedOutput: "ok" },
    });
  };
  reset();
  (api.mutations.set("active", { id: "persist-thread", cwd: state.config.defaultCwd, source: "local" }),
    api.workbench.threadOpened(state.active.id));
  replay();
  const firstGroup = document.querySelector("[data-agent-activity-group]"),
    summary = firstGroup?.querySelector(".activity-summary");
  summary?.click();
  const storageKey = Object.keys(localStorage).find((key) =>
    key.startsWith("panda-force-activity-group:persist-thread:persist-turn:persist-command-1"),
  );
  const firstOpen =
    summary?.classList.contains("open") && firstGroup?.querySelector(".activity-items")?.classList.contains("open");
  reset();
  replay();
  const restoredGroup = document.querySelector("[data-agent-activity-group]"),
    restoredSummary = restoredGroup?.querySelector(".activity-summary");
  return {
    firstOpen,
    storageValue: storageKey ? localStorage.getItem(storageKey) : null,
    restoredOpen:
      restoredSummary?.classList.contains("open") &&
      restoredGroup?.querySelector(".activity-items")?.classList.contains("open"),
  };
});
const reloadPersistenceBefore = await page.evaluate(() => {
  const api = globalThis.__pandaForceDebug,
    { state } = api;
  const reset = () => {
    for (const key of ["items", "turns", "activities", "activityItems", "dividers"])
      api.mutations.edit(key, (draft) => draft.clear());
    document.querySelector("#conversation").replaceChildren();
  };
  const replay = () => {
    api.notify("item/completed", {
      threadId: "reload-persist-thread",
      turnId: "reload-persist-turn",
      item: { id: "reload-command-1", type: "commandExecution", command: "bun test", aggregatedOutput: "tests passed" },
    });
    api.notify("item/completed", {
      threadId: "reload-persist-thread",
      turnId: "reload-persist-turn",
      item: {
        id: "reload-command-2",
        type: "commandExecution",
        command: "bun run check",
        aggregatedOutput: "build passed",
      },
    });
  };
  reset();
  (api.mutations.set("active", { id: "reload-persist-thread", cwd: state.config.defaultCwd, source: "local" }),
    api.workbench.threadOpened(state.active.id));
  replay();
  const group = document.querySelector("[data-agent-activity-group]"),
    summary = group?.querySelector(".activity-summary"),
    row = group?.querySelector('[data-item-id="reload-command-1"]');
  summary?.click();
  row?.click();
  api.setSidebarOpen(false);
  const groupKey = Object.keys(localStorage).find((key) =>
    key.startsWith("panda-force-activity-group:reload-persist-thread:reload-persist-turn:reload-command-1"),
  );
  const itemKey = "panda-force-activity-item:reload-persist-thread:reload-persist-turn:reload-command-1";
  return {
    groupOpen: summary?.classList.contains("open"),
    itemExpanded: row?.getAttribute("aria-expanded"),
    groupStored: groupKey ? localStorage.getItem(groupKey) : null,
    itemStored: localStorage.getItem(itemKey),
    sidebarHidden: document.body.classList.contains("sidebar-hidden"),
  };
});
await page.reload({ waitUntil: "networkidle" });
await page.waitForFunction(() => globalThis.__pandaForceDebug);
const reloadPersistenceAfter = await page.evaluate(() => {
  const api = globalThis.__pandaForceDebug,
    { state } = api;
  for (const key of ["items", "turns", "activities", "activityItems", "dividers"])
    api.mutations.edit(key, (draft) => draft.clear());
  document.querySelector("#conversation").replaceChildren();
  (api.mutations.set("active", { id: "reload-persist-thread", cwd: state.config.defaultCwd, source: "local" }),
    api.workbench.threadOpened(state.active.id));
  api.notify("item/completed", {
    threadId: "reload-persist-thread",
    turnId: "reload-persist-turn",
    item: { id: "reload-command-1", type: "commandExecution", command: "bun test", aggregatedOutput: "tests passed" },
  });
  api.notify("item/completed", {
    threadId: "reload-persist-thread",
    turnId: "reload-persist-turn",
    item: {
      id: "reload-command-2",
      type: "commandExecution",
      command: "bun run check",
      aggregatedOutput: "build passed",
    },
  });
  const group = document.querySelector("[data-agent-activity-group]"),
    summary = group?.querySelector(".activity-summary"),
    row = group?.querySelector('[data-item-id="reload-command-1"]'),
    output = row?.nextElementSibling;
  return {
    groupOpen:
      summary?.classList.contains("open") && group?.querySelector(".activity-items")?.classList.contains("open"),
    itemExpanded: row?.getAttribute("aria-expanded"),
    outputVisible: output && getComputedStyle(output).display !== "none",
    sidebarOpen: !document.body.classList.contains("sidebar-hidden"),
    sidebarShadow: getComputedStyle(document.querySelector("#sidebar")).boxShadow,
  };
});
await page.screenshot({ path: artifact("activity-reload-state.png"), fullPage: false });
const threadRestore = await page.evaluate(async () => {
  const api = globalThis.__pandaForceDebug,
    { state } = api,
    now = Date.now() / 1000,
    cwd = state.config.defaultCwd;
  history.replaceState(null, "", "/");
  localStorage.setItem("panda-force-active-thread", "remembered-thread");
  api.mutations.set("active", null);
  api.mutations.set("threads", []);
  api.mutations.set("transport", "ws");
  api.mutations.set("ws", {
    readyState: WebSocket.OPEN,
    send(raw) {
      const request = JSON.parse(raw);
      queueMicrotask(() => {
        const pending = state.pending.get(request.id);
        if (!pending) return;
        api.mutations.collection("pending").delete(request.id);
        if (request.method === "model/list") pending.resolve({ data: [] });
        else if (request.method === "thread/list")
          pending.resolve({
            data: [
              {
                id: "remembered-thread",
                name: "Remembered task",
                cwd,
                source: "local",
                recencyAt: now,
                updatedAt: now,
              },
            ],
          });
        else if (request.method === "thread/read")
          pending.resolve({
            thread: { id: "remembered-thread", name: "Remembered task", cwd, source: "local", turns: [] },
          });
        else pending.reject(new Error(`Unexpected RPC ${request.method}`));
      });
    },
  });
  await api.loadInitial();
  return {
    activeId: state.active?.id,
    storedId: localStorage.getItem("panda-force-active-thread"),
    heading: document.querySelector("#threadTitle")?.textContent?.trim(),
    selected: document.querySelector(".thread-item.active")?.dataset.id,
  };
});
const sidebar = await page.evaluate(async () => {
  const settle = async () => {
    await Promise.all(
      document
        .querySelector("#app")
        .getAnimations({ subtree: true })
        .filter((animation) => Number.isFinite(animation.effect?.getTiming().iterations))
        .map((animation) => animation.finished.catch(() => {})),
    );
  };
  const api = globalThis.__pandaForceDebug,
    node = document.querySelector("#sidebar"),
    button = document.querySelector("#toggleSidebar");
  api.setSidebarOpen(true);
  await settle();
  const open = {
    hidden: document.body.classList.contains("sidebar-hidden"),
    width: node.getBoundingClientRect().width,
    pressed: button.getAttribute("aria-pressed"),
  };
  api.setSidebarOpen(false);
  await settle();
  const closed = {
    hidden: document.body.classList.contains("sidebar-hidden"),
    width: node.getBoundingClientRect().width,
    shadow: getComputedStyle(node).boxShadow,
    pressed: button.getAttribute("aria-pressed"),
  };
  api.setSidebarOpen(true);
  return { open, closed };
});
console.log(
  JSON.stringify(
    { reasoning, groupPersistence, reloadPersistenceBefore, reloadPersistenceAfter, threadRestore, sidebar, errors },
    null,
    2,
  ),
);
await browser.close();
if (
  reasoning.started.text !== "Thinking" ||
  !reasoning.started.visible ||
  reasoning.started.hasLeadingIcon ||
  reasoning.started.role !== null
)
  throw new Error(`Reasoning must render immediately without a leading tool icon: ${JSON.stringify(reasoning)}`);
if (
  reasoning.streaming.text !== "Thinking" ||
  reasoning.streaming.output !== "Inspecting the source" ||
  !reasoning.streaming.outputVisible ||
  !reasoning.streaming.expanded
)
  throw new Error(`Reasoning deltas must stream while thinking: ${JSON.stringify(reasoning.streaming)}`);
if (
  reasoning.completed.text !== "Thought" ||
  reasoning.completed.hasLeadingIcon ||
  !reasoning.completed.hasChevron ||
  reasoning.completed.role !== "button" ||
  reasoning.completed.expanded !== "false" ||
  !reasoning.completed.outputHidden
)
  throw new Error(
    `Completed reasoning must collapse to the native Thought disclosure: ${JSON.stringify(reasoning.completed)}`,
  );
if (!groupPersistence.firstOpen || groupPersistence.storageValue !== "open" || !groupPersistence.restoredOpen)
  throw new Error(`Activity group expansion must survive reconstruction: ${JSON.stringify(groupPersistence)}`);
if (
  !reloadPersistenceBefore.groupOpen ||
  reloadPersistenceBefore.itemExpanded !== "true" ||
  reloadPersistenceBefore.groupStored !== "open" ||
  reloadPersistenceBefore.itemStored !== "open" ||
  !reloadPersistenceBefore.sidebarHidden
)
  throw new Error(`Activity expansion must persist before reload: ${JSON.stringify(reloadPersistenceBefore)}`);
if (
  !reloadPersistenceAfter.groupOpen ||
  reloadPersistenceAfter.itemExpanded !== "true" ||
  !reloadPersistenceAfter.outputVisible ||
  reloadPersistenceAfter.sidebarOpen ||
  reloadPersistenceAfter.sidebarShadow !== "none"
)
  throw new Error(
    `Activity expansion and the selected sidebar state must survive a real reload: ${JSON.stringify(reloadPersistenceAfter)}`,
  );
if (
  threadRestore.activeId !== "remembered-thread" ||
  threadRestore.storedId !== "remembered-thread" ||
  threadRestore.heading !== "Remembered task" ||
  threadRestore.selected !== "remembered-thread"
)
  throw new Error(`The selected thread must restore on bootstrap: ${JSON.stringify(threadRestore)}`);
if (
  sidebar.open.hidden ||
  sidebar.open.width < 220 ||
  sidebar.open.pressed !== "true" ||
  !sidebar.closed.hidden ||
  sidebar.closed.width > sidebar.open.width ||
  sidebar.closed.shadow !== "none" ||
  sidebar.closed.pressed !== "false"
)
  throw new Error(`Desktop sidebar state or collapsed shadow is incorrect: ${JSON.stringify(sidebar)}`);
if (errors.length) throw new Error(`Browser errors: ${errors.join("; ")}`);
