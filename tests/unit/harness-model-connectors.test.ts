import { SpendingLedger } from "../../src/server/security/spending/ledger.js";
import { Admission } from "../../src/server/security/control/admission.js";
import { SecurityPolicy } from "../../src/server/security/control/policy.js";
import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { createSystemConnectorFeature } from "../../src/server/system-connectors/feature.js";
import { HarnessModelConnections } from "../../src/server/harness/model-connections.js";
import { HarnessRegistry } from "../../src/server/harness/registry.js";
import { openModelGateway } from "../../src/server/harness/model-gateway.js";

test("runtime bindings retain the exact provider and model, observe credential rotation and deny revoked or unrelated access", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-connected-runtime-"));
  const store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
  const admin = { owner: "admin", administrator: true },
    member = { owner: "member", administrator: false };
  let key = "fixture-provider-private-key",
    inference = 0;
  let errorStatus = 0;
  const upstream = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.headers.get("authorization") !== "Bearer " + key) return new Response(null, { status: 401 });
      if (new URL(request.url).pathname === "/v1/models")
        return Response.json({ data: [{ id: "fixture" }, { id: "other" }] });
      if (new URL(request.url).pathname === "/v1/responses") {
        const body = await request.json();
        expect(body.model).toBe("fixture");
        inference++;
        if (errorStatus) return new Response("private error", { status: errorStatus });
        return new Response(
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","id":"r","usage":{"input_tokens":8,"output_tokens":5}}}\n\n',
          {
            headers: { "Content-Type": "text/event-stream" },
          },
        );
      }
      return new Response(null, { status: 404 });
    },
  });
  let gateway: Awaited<ReturnType<typeof openModelGateway>> | undefined;
  try {
    const baseUrl = "http://127.0.0.1:" + upstream.port + "/v1";
    const registry = createSystemConnectorFeature({
      stateRoot: root,
      metadata: store,
      principal: () => admin,
      env: {
        PANDA_FORCE_MODEL_CONNECTOR_URLS: JSON.stringify([baseUrl]),
      },
    }).registry;
    const policy = new SecurityPolicy(store);
    const ledger = new SpendingLedger(store);
    const connections = new HarnessModelConnections(registry, new Admission(policy, ledger));
    const factory = {
      async create() {
        throw new Error("registration must not launch CLI");
      },
    };
    const harness = new HarnessRegistry(
      store,
      [
        { id: "codex", name: "Official", deployment: "local", kind: "codex", factory },
        {
          id: "connector",
          name: "Custom",
          deployment: "container",
          kind: "codex",
          modelConnectorProtocol: "responses",
          factory,
        },
      ],
      connections,
    );
    await harness.initialize();
    expect((await harness.catalog(admin)).runtimes.map((item) => item.id)).toEqual(["codex"]);
    expect((await harness.catalog(member)).modelConnections).toBeUndefined();
    const input = {
      id: randomUUID(),
      typeId: "model-provider",
      revision: 0,
      name: "Model",
      enabled: true,
      settings: { baseUrl, model: "fixture", protocol: "responses" },
      credentials: { apiKey: key },
    };
    const created = await registry.save(admin, input);
    const draft = {
      profileId: "connector",
      name: "Provider runtime",
      modelConnectorId: input.id,
      enabled: true,
      access: "administrators" as const,
      defaultModel: null,
      defaultEffort: null,
    };
    await expect(harness.configure(admin, draft)).rejects.toMatchObject({ code: "invalidInput" });
    const verified = await registry.test(admin, input.id, created.revision);
    expect((await harness.catalog(admin)).modelConnections).toEqual([
      { id: input.id, name: "Model", model: "fixture", protocol: "responses" },
    ]);
    await expect(harness.configure(admin, { ...draft, profileId: "codex" })).rejects.toMatchObject({
      code: "invalidInput",
    });
    await expect(harness.configure(member, draft)).rejects.toMatchObject({ code: "forbidden" });
    const operationId = randomUUID();
    const result = await harness.create(admin, draft, operationId);
    const runtime = await harness.require(admin, result.receipt.runtimeId);
    expect(runtime.modelConnectorId).toBe(input.id);
    expect(runtime.modelConnectorScope).toHaveLength(64);
    expect(JSON.stringify(result)).not.toContain(key);
    await expect(
      harness.configure(admin, {
        ...draft,
        id: runtime.id,
        revision: runtime.revision,
        modelConnectorId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "conflict" });
    gateway = await openModelGateway(connections, runtime, admin.owner, "responses");
    expect(gateway.token).not.toBe(key);
    const call = (model = "fixture", route = "responses", token = gateway!.token) =>
      fetch(gateway!.baseUrl + "/" + route, {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ model }),
      });
    expect((await call("fixture", "responses", "wrong")).status).toBe(401);
    expect((await call("other")).status).toBe(400);
    expect((await call("fixture", "files")).status).toBe(404);
    expect(inference).toBe(0);
    expect(await (await call()).text()).toContain("response.completed");
    const actor = { actor: admin.owner, session: "test", address: "127.0.0.1" };
    const target = { scope: "account", id: "provider" } as const;
    await policy.change(
      0,
      { action: "assign", account: target.id, source: "connector:" + input.id, limit: "unknown" },
      actor,
    );
    await policy.change(1, { action: "pause", target }, actor);
    expect((await call()).status).toBe(403);
    expect(inference).toBe(1);
    await policy.change(2, { action: "resume", target }, actor);
    key = "rotated-fixture-provider-key";
    const rotated = await registry.save(admin, { ...input, revision: verified.revision, credentials: { apiKey: key } });
    expect((await call()).status).toBe(403);
    const retested = await registry.test(admin, input.id, rotated.revision);
    expect((await call()).status).toBe(200);
    for (const status of [429, 200]) {
      errorStatus = status;
      const response = await call();
      expect(response.status).toBe(status === 200 ? 502 : 429);
      expect(await response.text()).not.toContain("private error");
    }
    const overview = await ledger.overview();
    expect(overview.recent.filter((e) => e.channel === "gateway" && e.status === "failed")).toHaveLength(2);
    expect(overview.days.at(-1)).toMatchObject({ gateway: 4, calls: 0 });
    errorStatus = 0;
    const projectId = "project-a",
      botId = "bot-a";
    const gate = connections.admission!;
    await ledger.change(
      {
        action: "budget",
        rule: {
          scope: "project",
          id: projectId,
          metric: "gateway",
          limit: 1,
          period: "day",
          enforce: true,
          email: false,
        },
      },
      0,
      admin.owner,
      "en",
    );
    const statuses: number[] = [];
    const unused = async (): Promise<never> => {
      throw Error("unexpected operation");
    };
    const agent = gateway.bind({
      initialize: unused,
      create: unused,
      load: unused,
      close: unused,
      cancel: unused,
      respondPermission: unused,
      async prompt(_session, input) {
        if (input.text === "abort") throw Error("cancelled");
        for (let i = 0; i < Number(input.text); i++) {
          const response = await call();
          statuses.push(response.status);
          await response.text();
        }
        return { stopReason: "complete" };
      },
    });
    const turn = (text: string, projectId?: string) =>
      agent.prompt(
        { id: "test", cwd: root },
        { text, projectId, model: "fixture", effort: null, operationId: randomUUID(), attachments: [] },
        async () => {},
      );
    await gate.within({ owner: admin.owner, botId, workload: "bots" }, () => turn("2", projectId));
    expect(statuses).toEqual([200, 403]);
    await expect(gate.within({ owner: admin.owner, botId }, () => turn("abort", projectId))).rejects.toThrow(
      "cancelled",
    );
    await gate.within({ owner: member.owner, botId, projectId }, () => turn("1"));
    await turn("1", "project-b");
    expect(statuses).toEqual([200, 403, 200, 200]);
    const entries = (await ledger.overview()).recent;
    expect(
      entries
        .filter((e) => e.projectId === projectId && e.botId === botId)
        .map((e) => e.status)
        .sort(),
    ).toEqual(["blocked", "done"]);
    expect(entries.find((e) => e.projectId === "project-b")?.botId).toBeUndefined();
    expect(entries.filter((e) => !e.projectId && !e.botId && e.status === "done")).toHaveLength(3);
    const disabled = await registry.setEnabled(admin, input.id, retested.revision, false);
    expect((await call()).status).toBe(403);
    expect((await harness.create(admin, draft, operationId)).receipt).toEqual(result.receipt);
    const enabled = await registry.setEnabled(admin, input.id, disabled.revision, true);
    const changed = await registry.save(admin, {
      ...input,
      revision: enabled.revision,
      credentials: { apiKey: key },
      settings: { ...input.settings, model: "other" },
    });
    await registry.test(admin, input.id, changed.revision);
    expect((await call()).status).toBe(403);
    expect(inference).toBe(7);
  } finally {
    gateway?.close();
    upstream.stop(true);
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

import { relayModel } from "../../src/server/harness/model-relay.js";

test("gateway keeps the policy flight open through EOF and interrupts a paused stream", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-model-stream-"));
  const store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
  try {
    const policy = new SecurityPolicy(store);
    const ledger = new SpendingLedger(store);
    const admission = new Admission(policy, ledger);
    let upstream!: ReadableStreamDefaultController<Uint8Array>;
    const start = () =>
      relayModel({
        admission,
        target: { owner: "stream-owner" },
        protocol: "responses",
        body: "{}",
        signal: new AbortController().signal,
        send: async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                upstream = controller;
              },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
          ),
      });
    const event =
      'data: {"type":"response.completed","response":{"status":"completed","id":"r","usage":{"input_tokens":8,"output_tokens":5}}}\n\n';
    const first = await start();
    const text = first.text();
    upstream.enqueue(new TextEncoder().encode(event));
    expect((await ledger.overview()).unresolved.find((e) => e.channel === "gateway")?.status).toBe("pending");
    upstream.close();
    expect(await text).toBe(event);
    for (let i = 0; i < 50; i++) {
      if ((await ledger.overview()).recent.some((e) => e.status === "done")) break;
      await Bun.sleep(5);
    }
    expect((await ledger.overview()).recent.find((e) => e.status === "done")?.tokens).toBe(13);
    const second = await start();
    const read = second.text().then(
      () => false,
      () => true,
    );
    await policy.change(
      0,
      { action: "pause", target: { scope: "user", id: "stream-owner" } },
      { actor: "admin", session: "s", address: "127.0.0.1" },
    );
    await admission.refresh();
    expect(await read).toBeTrue();
    for (let i = 0; i < 50; i++) {
      if ((await ledger.overview()).unresolved.some((e) => e.status === "uncertain")) break;
      await Bun.sleep(5);
    }
    expect(
      (await ledger.overview()).unresolved.some((e) => e.status === "uncertain" && e.tokens === undefined),
    ).toBeTrue();
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("gateway distinguishes provider failure, incomplete streams, transport loss and client cancellation", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-model-errors-"));
  const store = new SQLiteHarnessMetadata(join(root, "metadata.sqlite"));
  try {
    const ledger = new SpendingLedger(store);
    const admission = new Admission(new SecurityPolicy(store), ledger);
    for (const owner of ["provider", "missing", "invalid", "lost", "cancel"]) {
      let control!: ReadableStreamDefaultController<Uint8Array>;
      const response = await relayModel({
        admission,
        target: { owner },
        protocol: "responses",
        body: "{}",
        signal: new AbortController().signal,
        send: async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                control = controller;
              },
            }),
            { headers: { "Content-Type": "text/event-stream" } },
          ),
      });
      if (owner === "cancel") await response.body!.cancel();
      else if (owner === "lost") {
        control.error(Error("disconnected"));
        await expect(response.text()).rejects.toThrow();
      } else {
        const data =
          owner === "provider"
            ? 'data: {"type":"response.failed"}\n\n'
            : owner === "invalid"
              ? "data: {"
              : 'data: {"type":"response.completed","response":{"id":"r","status":"completed"}}\n\n';
        control.enqueue(new TextEncoder().encode(data));
        control.close();
        expect(await response.text()).toBe(data);
      }
    }
    for (let i = 0; i < 60; i++) {
      const { recent, unresolved } = await ledger.overview();
      if (recent.length === 1 && unresolved.filter((e) => e.status === "uncertain").length === 4) break;
      await Bun.sleep(5);
    }
    const { recent, unresolved } = await ledger.overview();
    expect(recent.map((e) => [e.owner, e.status])).toEqual([["provider", "failed"]]);
    expect(
      unresolved
        .filter((e) => e.status === "uncertain" && e.tokens === undefined)
        .map((e) => e.owner)
        .sort(),
    ).toEqual(["cancel", "invalid", "lost", "missing"]);
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});
