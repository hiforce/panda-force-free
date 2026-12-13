import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { sessionListStatus } from "../../src/client/workbench/session-list-status.js";
import { creationSessionRoute } from "../../src/client/navigation/creation-session-route.js";
import { parseWorkbenchRoute, workbenchLinkPath, workbenchView } from "../../src/client/navigation/workbench-route.js";

const dom = new JSDOM("", { url: "https://example.test/create" });
function path(href: string, attributes = {}, event = {}) {
  const anchor = dom.window.document.createElement("a");
  anchor.href = href;
  for (const [key, value] of Object.entries(attributes)) anchor.setAttribute(key, String(value));
  return workbenchLinkPath(anchor, { button: 0, ...event }, dom.window.location.href);
}

test("application links share the router with or without navigation markers", () => {
  for (const href of [
    "/skills/writing",
    "/settings/bots",
    "/bots",
    "/project?id=project-id&tab=sessions",
    "/documents?project=personal&document=doc-id",
    "/publish/x?project=project-id",
    "/task/session-id",
    "/",
  ]) {
    expect(path(href)).toBe(href);
    expect(path(href, { "data-wb": "route", "data-route": href })).toBe(href);
  }
  expect(path("https://example.test/skills/writing")).toBe("/skills/writing");
  expect(path("/skills/writing#versions")).toBe("/skills/writing#versions");
});

test("browser actions, downloads, external destinations and local fragments remain native", () => {
  for (const event of [
    { button: 1 },
    { button: 2 },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { altKey: true },
    { defaultPrevented: true },
  ])
    expect(path("/skills/writing", {}, event)).toBeNull();
  for (const attributes of [
    { download: "" },
    { target: "_blank" },
    { target: "named-window" },
    { rel: "external noopener" },
    { "data-native-navigation": "" },
  ])
    expect(path("/skills/writing", attributes)).toBeNull();
  expect(path("/skills/writing", { target: "_self" })).toBe("/skills/writing");
  for (const href of [
    "https://external.test/skills/writing",
    "https://example.test:8443/skills",
    "/api/cli/manual",
    "/auth/login",
    "/unknown-page",
    "mailto:test@example.test",
    "javascript:void(0)",
    "http://[",
    "#section",
    "/create#section",
    "",
  ])
    expect(path(href)).toBeNull();
});

test("workbench view selection preserves personal, project, and creation deep links", () => {
  const view = (path: string, current = path) => {
    const routeUrl = new URL(path, dom.window.location.href);
    const currentUrl = new URL(current, dom.window.location.href);
    return workbenchView(parseWorkbenchRoute(routeUrl), routeUrl, currentUrl, creationSessionRoute(currentUrl));
  };
  expect(view("/workspace?creation=task-id")).toBe("creation");
  expect(view("/create")).toBe("creation");
  expect(view("/create?asset=image-id")).toBe("documents");
  expect(view("/create?view=works")).toBe("documents");
  expect(view("/create?view=activity&asset=image-id")).toBe("activity");
  expect(view("/project?id=project-id")).toBe("project-content");
  expect(view("/project?id=project-id&tab=sessions")).toBe("project-sessions");
  expect(view("/project?id=project-id&tab=code")).toBe("project-code");
  expect(view("/project?id=project-id&tab=memory")).toBe("project-memory");
  expect(view("/project?id=project-id&tab=documents", "/project?id=project-id&tab=documents&document=doc-id")).toBe(
    "documents",
  );
  expect(view("/task/session-id?memoryMessage=message-id")).toBe("memory-source");
  expect(view("/tools/executors")).toBe("tools");
});

test("workbench session and Gadget status use the same presentation priority", () => {
  expect(sessionListStatus({ type: "active", activeFlags: ["waitingOnUserInput"] }, "running", false)).toBe(
    "workbench.needsReview",
  );
  expect(sessionListStatus({ type: "active" }, "running", true)).toBe("workbench.needsReview");
  expect(sessionListStatus({ type: "active" }, undefined, false)).toBe("common.inProgress");
  expect(sessionListStatus({ type: "systemError" }, "completed", false)).toBe("common.failed");
  expect(sessionListStatus(undefined, "completed", false)).toBe("sessions.completed");
  expect(sessionListStatus(undefined, undefined, false)).toBe("common.ready");
});
