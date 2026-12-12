import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable, Writable } from "node:stream";
import { chromium } from "playwright";
import { CliProfiles } from "../../src/cli/profiles.ts";
import { runPandaCli } from "../../src/cli/application.ts";
import { CLI_CAPABILITIES } from "../../src/shared/cli/contracts.ts";
import { createAppFixture, waitFor } from "../support/app-fixture.mjs";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.ts";
import { save } from "../../src/server/project-memory/storage/values.ts";
import {
  conversationKey,
  evidenceKey,
  evidenceKind,
  namespace,
  nativeMemoryKey,
  nativeMemoryKind,
  nativeMemorySourceId,
} from "../../src/server/project-memory/records.ts";

const profileRoot = await mkdtemp(join(tmpdir(), "panda-cli-catalog-"));
const app = await createAppFixture({
  steerableCodex: true,
  completedTurnNotifications: true,
  startupTimeoutMs: 45000,
  extraEnvironment: ({ dir }) => {
    const account = join(dir, "catalog-grok-account");
    mkdirSync(account, { recursive: true });
    writeFileSync(join(account, "auth.json"), '{"fixture":{"access_token":"fixture-only"}}');
    return {
      PANDA_FORCE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "grok-catalog",
          name: "Grok Build",
          command: new URL("../support/grok-acp-fixture.mjs", import.meta.url).pathname,
          accountHome: account,
        },
      ]),
    };
  },
});
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext();
  await app.signIn(context);
  const issuedResponse = await context.request.post(app.base + "/api/cli/clients", {
    headers: { Origin: app.base },
    data: {
      kind: "cli",
      name: "Catalog fixture",
      projectScope: "allAccessible",
      capabilities: CLI_CAPABILITIES,
      expiresInDays: 1,
    },
  });
  assert.equal(issuedResponse.status(), 201);
  const issued = await issuedResponse.json();
  const headers = {
    "x-panda-cli-protocol": "1",
    "content-type": "application/json",
  };
  const execute = async (command, args = {}, status = 200, grant = issued) => {
    const reply = await fetch(app.base + "/api/cli/v1/execute", {
      method: "POST",
      headers: {
        ...headers,
        authorization: "Bearer " + grant.apiKey,
        "x-panda-client-id": grant.registration.clientId,
      },
      body: JSON.stringify({ schema: 1, command, args }),
    });
    const result = await reply.json();
    assert.equal(reply.status, status, command + " " + JSON.stringify(result.error));
    return result.data;
  };
  const catalog = await execute("projects.list");
  const operation = randomUUID(),
    request = {
      revision: catalog.revision,
      requestId: operation,
      payload: { name: "CLI Fixture", code: "cli-fixture" },
    };
  const first = await execute("projects.create", request),
    again = await execute("projects.create", request);
  assert.equal(again.project.id, first.project.id);
  const project = first.project.id;
  const catalogKeyResponse = await context.request.post(app.base + "/api/cli/clients", {
    headers: { Origin: app.base },
    data: {
      kind: "cli",
      name: "Shared catalog project key",
      projectScope: "selected",
      projects: [project],
      capabilities: ["skills:read", "templates:read"],
      expiresInDays: 1,
    },
  });
  assert.equal(catalogKeyResponse.status(), 201);
  const catalogKey = await catalogKeyResponse.json();
  const catalogResults = {};
  for (const catalogName of ["skills", "templates"]) {
    const result = await execute(catalogName + ".list", {}, 200, catalogKey);
    assert.ok(Array.isArray(result[catalogName]));
    assert.deepEqual(await execute(catalogName + ".list", { project }, 200, catalogKey), result);
    await execute(catalogName + ".list", { project: "personal" }, 403, catalogKey);
    await execute(catalogName + ".read", { id: "missing" }, 404, catalogKey);
    const discovery = await execute("system.capabilities", {}, 200, catalogKey);
    assert.equal(discovery.commands.find(({ id }) => id === catalogName + ".list").available, true);
    catalogResults[catalogName] = result;
  }
  await execute("documents.list", { project }, 403, catalogKey);
  await execute("documents.list", {}, 400);

  const created = await execute("documents.create", {
    project,
    requestId: randomUUID(),
    payload: { treeVersion: 0, title: "CLI document", locale: "en" },
  });
  const id = created.document.id,
    revisionId = created.document.revisionId;
  const revision = {
    project,
    id,
    requestId: randomUUID(),
    payload: {
      version: created.draft.version,
      baseRevisionId: created.draft.baseRevisionId,
      working: {
        title: "CLI document",
        locale: "en",
        body: {
          schema: 1,
          format: "richtext",
          document: {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Exact CLI revision" }] }],
          },
        },
      },
    },
  };
  const draft = (await execute("documents.update", revision)).draft;
  assert.ok(draft.version > created.draft.version);
  assert.equal((await execute("documents.update", revision)).draft.version, draft.version);
  await execute("documents.save", {
    project,
    id,
    requestId: randomUUID(),
    payload: { revisionId, draftVersion: draft.version },
  });
  const detail = await execute("documents.read", { project, id });
  const { artifact } = await execute("documents.export", {
    project,
    id,
    sourceVersion: detail.revision.id,
    format: "markdown",
  });
  assert.equal(artifact.content.trim(), "Exact CLI revision");
  assert.equal(artifact.sha256, createHash("sha256").update(artifact.content).digest("hex"));
  const sessionArgs = { project, runtime: "codex", requestId: randomUUID() };
  const { session } = await execute("sessions.create", sessionArgs);
  assert.match(session.id, /^harness:/);
  assert.equal((await execute("sessions.create", sessionArgs)).session.id, session.id);
  assert.ok((await execute("sessions.list", { project })).sessions.some(({ id }) => id === session.id));
  assert.ok((await execute("memory.preferences.read", { project, id: session.id })).preferences.policy);
  const send = { project, id: session.id, requestId: randomUUID(), payload: { text: "Start the comparison turn." } };
  const admitted = await execute("sessions.send", send);
  assert.equal((await execute("sessions.send", send)).turnId, admitted.turnId);
  const watcher = await waitFor(async () => {
    const current = await execute("sessions.watch", { project, id: session.id, seconds: 1 });
    return current.canSteer ? current : null;
  });
  const steer = {
    project,
    id: session.id,
    requestId: randomUUID(),
    turn: admitted.turnId,
    payload: { text: "CLI supplement" },
  };
  await execute("sessions.steer", steer);
  await execute("sessions.steer", steer);
  const completed = await waitFor(async () => {
    const latest = await execute("sessions.watch", { project, id: session.id, after: watcher.after, seconds: 1 });
    return latest.run?.status === "complete" ? latest : null;
  });
  assert.equal(completed.messages.filter(({ text }) => text === "CLI supplement").length, 1);
  assert.ok(completed.messages.some(({ text }) => text.includes("Accepted CLI supplement")));
  const current = (await execute("sessions.read", { project, id: session.id })).session;
  const switchArgs = { project, id: session.id, runtime: "grok-catalog", revision: current.revision };
  const switched = (await execute("sessions.switch", switchArgs)).session;
  assert.equal(switched.id, session.id);
  assert.equal(switched.runtimeId, "grok-catalog");
  await execute("sessions.switch", switchArgs, 409);
  assert.ok(
    (await execute("sessions.messages", { project, id: session.id })).messages.some(
      ({ text }) => text === "CLI supplement",
    ),
  );

  const memoryRecords = new SQLiteHarnessMetadata(join(app.dir, "panda-state/data/harness.sqlite"));
  try {
    const managedId = session.id.slice("harness:".length);
    const managed = JSON.parse((await memoryRecords.read(conversationKey(managedId))).data);
    async function verifyEvidenceBlocksDetach(publicId, sourceId, { legacy = false } = {}) {
      const rowId = randomUUID();
      const idempotencyKey = evidenceKey(rowId);
      await memoryRecords.transaction((tx) =>
        save(tx, idempotencyKey, evidenceKind, namespace(managed.owner, project), {
          id: rowId,
          key: "cli-detach-fixture",
          scope: "project",
          value: "Committed evidence",
          replaces: false,
          recordedAt: Date.now(),
          ...(legacy
            ? { legacy: { id: publicId, cwd: app.alpha } }
            : { conversationId: sourceId, messageId: randomUUID(), generation: 0 }),
        }),
      );
      try {
        const { revision } = await execute("projects.list");
        await execute("projects.sessions.detach", { project, id: publicId, revision }, 409);
        assert.equal((await execute("projects.list")).revision, revision);
      } finally {
        await memoryRecords.transaction(async (tx) => {
          const row = await tx.get(idempotencyKey);
          if (row) await tx.remove(row.id, row.revision);
        });
      }
    }
    await verifyEvidenceBlocksDetach(session.id, managedId);
    const nativeId = "old-alpha";
    const nativeSourceId = nativeMemorySourceId(nativeId);
    await execute("projects.sessions.attach", {
      project,
      id: nativeId,
      revision: (await execute("projects.list")).revision,
    });
    await memoryRecords.transaction((tx) =>
      save(tx, nativeMemoryKey(nativeSourceId), nativeMemoryKind, managed.owner, {
        id: nativeSourceId,
        nativeId,
        owner: managed.owner,
        projectId: project,
        cwd: app.alpha,
        revision: 1,
        archivedAt: null,
        lastSeq: 0,
        historyBytes: 0,
      }),
    );
    await verifyEvidenceBlocksDetach(nativeId, nativeSourceId);
    await verifyEvidenceBlocksDetach(nativeId, nativeSourceId, { legacy: true });
    const { revision } = await execute("projects.list");
    await execute("projects.sessions.detach", { project, id: nativeId, revision });
  } finally {
    await memoryRecords.close();
  }

  const { revision: expected } = await execute("projects.list");
  await execute("projects.sessions.detach", { project, id: session.id, revision: expected });
  await execute("sessions.read", { project, id: session.id }, 404);
  assert.equal((await execute("sessions.read", { project: "personal", id: session.id })).session.id, session.id);
  const assistant = (await execute("assistants.create", { payload: { code: "cli-assistant", name: "CLI assistant" } }))
    .assistant;
  const profiles = new CliProfiles(profileRoot);
  await profiles.register("fixture", issued.registration);
  await profiles.login("fixture", issued.apiKey);
  await profiles.register("default", catalogKey.registration);
  await profiles.login("default", catalogKey.apiKey);
  const keyPath = join(profileRoot, "task.key");
  let stdout = "";
  const output = new Writable({
    write(bytes, _encoding, done) {
      stdout += bytes.toString();
      done();
    },
  });
  assert.equal(
    await runPandaCli(["skills", "list", "--json"], { input: Readable.from([]), output, error: output }, profiles),
    0,
    stdout,
  );
  assert.deepEqual(JSON.parse(stdout).data, catalogResults.skills);
  stdout = "";
  const exit = await runPandaCli(
    [
      "assistants",
      "keys",
      "issue",
      "--id",
      assistant.id,
      "--name",
      "CLI key",
      "--days",
      "2",
      "--out",
      keyPath,
      "--profile",
      "fixture",
      "--json",
    ],
    { input: Readable.from([]), output, error: output },
    profiles,
  );
  assert.equal(exit, 0);
  const secret = (await readFile(keyPath, "utf8")).trim();
  assert.match(secret, /^pfb_/);
  assert.ok(!stdout.includes(secret));
  assert.equal((await stat(keyPath)).mode & 0o777, 0o600);
  const key = JSON.parse(stdout).data.key;
  await execute("assistants.disable", { id: assistant.id, revision: assistant.revision });
  const denied = await fetch(app.base + "/api/v1/bots/cli-assistant/tasks", {
    method: "POST",
    headers: {
      authorization: "Bearer " + secret,
      "content-type": "application/json",
      "idempotency-key": "held-submission",
    },
    body: JSON.stringify({ externalTaskId: "one", instructions: "Summarize", input: { text: "Example", images: [] } }),
  });
  assert.equal(denied.status, 409);
  await execute("assistants.keys.revoke", { id: assistant.id, key: key.id });
  const assetPath = join(profileRoot, "example.txt");
  const metaPath = join(profileRoot, "asset.json");
  await writeFile(assetPath, "Verified original\n");
  await writeFile(
    metaPath,
    JSON.stringify({
      id: "c-" + randomUUID(),
      operationId: randomUUID(),
      kind: "file",
      title: "Uploaded file",
      locale: "en",
    }),
  );
  stdout = "";
  assert.equal(
    await runPandaCli(
      [
        "assets",
        "upload",
        "--project",
        project,
        "--file",
        assetPath,
        "--input",
        metaPath,
        "--profile",
        "fixture",
        "--json",
      ],
      { input: Readable.from([]), output, error: output },
      profiles,
    ),
    0,
    stdout,
  );
  const asset = JSON.parse(stdout).data.artifact;
  assert.equal((await execute("assets.read", { project, id: asset.id })).asset.source.digest, asset.source.digest);
  const copy = await execute("sources.ingest", {
    project,
    id: "c-" + randomUUID(),
    requestId: randomUUID(),
    payload: { asset: asset.id, version: asset.version },
  });
  assert.equal(copy.artifact.source.digest, asset.source.digest);
  assert.equal((await execute("workspace.files.list", { project })).path, "");
  const guide = await context.request.get(app.base + "/api/cli/manual");
  assert.equal(guide.status(), 200);
  assert.match(await guide.text(), /中文使用指导/);
  await context.close();
  console.log(
    "Shared catalogs, saved CLI connection, projects, documents, Harness steering and switching, assistant keys and transfers verified.",
  );
} finally {
  await browser.close();
  await app.dispose();
  await rm(profileRoot, { recursive: true, force: true });
}
