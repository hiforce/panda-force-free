import { expect, test } from "bun:test";
import { settingsReturnDestination } from "../../src/client/settings-pages/navigation-model.js";

const origin = "https://panda.example";
test("closing settings restores the saved local application route, including query and hash", () => {
  expect(settingsReturnDestination("/task/harness%3A123?mode=chat#reply", origin)).toBe(
    "/task/harness%3A123?mode=chat#reply",
  );
  expect(settingsReturnDestination("/projects", origin)).toBe("/projects");
});
test("closing directly opened settings or an invalid saved route returns to the workspace", () => {
  for (const value of [
    undefined,
    "/settings/agent",
    "/settings/profile?x=1",
    "//elsewhere.example",
    "https://elsewhere.example",
    "/\\elsewhere.example",
  ])
    expect(settingsReturnDestination(value, origin)).toBe("/workspace");
});
