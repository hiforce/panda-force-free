import { expect, test } from "bun:test";
import { AsyncViewState } from "../../src/client/core/async-view-state.js";

test("superseded and closed views cannot apply a late result", async () => {
  const lifetime = new AbortController();
  const view = new AsyncViewState(lifetime.signal);
  const old = view.start();
  const superseded = Promise.resolve().then(() => old.isCurrent());
  const current = view.start();
  expect(old.signal.aborted).toBe(true);
  expect(await superseded).toBe(false);
  expect(current.isCurrent()).toBe(true);

  view.cancel();
  expect(current.signal.aborted).toBe(true);
  expect(current.isCurrent()).toBe(false);

  const reopened = view.start();
  lifetime.abort();
  expect(reopened.signal.aborted).toBe(true);
  expect(reopened.isCurrent()).toBe(false);
  expect(view.start().isCurrent()).toBe(false);
});

test("filtering aborts active reads and preserves only the latest scheduled request", async () => {
  const view = new AsyncViewState();
  const original = view.start();
  const issued: string[] = [];
  view.schedule(() => {
    issued.push("old");
  }, 0);
  expect(original.signal.aborted).toBe(true);
  view.schedule(() => {
    issued.push("latest");
  }, 0);
  await Bun.sleep(20);
  expect(issued).toEqual(["latest"]);

  view.schedule(() => {
    issued.push("discarded");
  }, 0);
  const immediate = view.start();
  await Bun.sleep(20);
  expect(issued).toEqual(["latest"]);
  expect(immediate.isCurrent()).toBe(true);
});
