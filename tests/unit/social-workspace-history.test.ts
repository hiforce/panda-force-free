import { expect, test } from "bun:test";
import type { WorkflowRecord } from "../../src/shared/delivery/workflow.js";
import { SocialPublicationHistory } from "../../src/client/social/workspace-history.js";

const record = (id: string, phase: WorkflowRecord["phase"]) =>
  ({ plan: { id, kind: "x-post" }, phase }) as WorkflowRecord;

test("a delayed publication list cannot replace the state applied after a command", async () => {
  const lifetime = new AbortController();
  const old = Promise.withResolvers<{ publications: WorkflowRecord[] }>();
  const initial = record("selected", "running");
  const latest = record("selected", "cancelled");
  let firstSignal: AbortSignal | undefined;
  const history = new SocialPublicationHistory(lifetime.signal, {
    list: async (_space, _sourceProject, signal) => {
      if (firstSignal) return { publications: [latest] };
      firstSignal = signal;
      return old.promise;
    },
    detail: async () => ({ publication: initial }),
  });
  history.remember(initial);
  const first = history.refresh("space", "source");
  history.cancelRead();
  expect(firstSignal?.aborted).toBe(true);
  expect(await history.refresh("space", "source")).toBe(true);
  old.resolve({ publications: [initial] });
  expect(await first).toBe(false);
  expect(history.current).toBe(latest);
});

test("closing during a retained selection detail read leaves the current record untouched", async () => {
  const lifetime = new AbortController();
  const detail = Promise.withResolvers<{ publication: WorkflowRecord }>();
  const readDetail = Promise.withResolvers<AbortSignal | undefined>();
  const selected = record("selected", "running");
  const history = new SocialPublicationHistory(lifetime.signal, {
    list: async () => ({ publications: [record("newer", "prepared")] }),
    detail: async (_kind, id, signal) => {
      expect(id).toBe(selected.plan.id);
      readDetail.resolve(signal);
      return detail.promise;
    },
  });
  history.remember(selected);
  const refresh = history.refresh("space");
  const detailSignal = await readDetail.promise;
  lifetime.abort();
  expect(detailSignal?.aborted).toBe(true);
  detail.resolve({ publication: record("selected", "completed") });
  expect(await refresh).toBe(false);
  expect(history.records).toEqual([selected]);
});
