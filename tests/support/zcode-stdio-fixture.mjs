#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";

const settings = JSON.parse(readFileSync(process.env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE, "utf8"));
const send = (message) => process.stdout.write(JSON.stringify(message) + "\n");
let session, taskTools, pending, writePermission;
const eventFor = (turnId) => (type, payload) =>
  send({ method: "session/event", params: { sessionId: session.sessionId, turnId, type, payload } });
const complete = ({ event, inputId }, response, resultType = "success") =>
  event("turn.completed", {
    inputId,
    resultType,
    response,
    usage: { source: "provider", inputTokens: 10, outputTokens: 5, totalTokens: 15 },
  });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  if (method === "runtime/capabilities") {
    send({ id, result: { sessionWorkspaceRouting: true } });
  } else if (method === "v4/commands/query" && settings.steering && params.clock) {
    const results = params.commands.map((key) => ({ key, result: "unknown" }));
    send({ id, result: { results, clock: { instanceId: "fixture", receivedAt: 0, sentAt: 1 } } });
  } else if (method === "session/create" || method === "session/resume") {
    if (settings.applicationProbe && params.mcpServers) {
      if (params.mode !== "build" || params.mcpServers.length !== 1 || params.mcpServers[0].name !== "panda")
        throw Error("Unexpected scoped ZCode session");
      const [server] = params.mcpServers;
      const rpc = async (method, params) => {
        const reply = await fetch(server.url, {
          method: "POST",
          headers: Object.fromEntries(server.headers.map(({ name, value }) => [name, value])),
          body: JSON.stringify({ jsonrpc: "2.0", id: crypto.randomUUID(), method, params }),
        });
        const body = await reply.json();
        if (!reply.ok || body.error) throw Error("MCP fixture request failed");
        return body.result;
      };
      const { tools } = await rpc("tools/list");
      const names = tools.map((tool) => `mcp__panda__${tool.name}`);
      if (tools.some(({ name }) => name === "panda_artifacts_import_file")) names.push("Write");
      if (JSON.stringify(params.toolAllowlist) !== JSON.stringify(names.length ? names : ["pandaforce_no_tools"]))
        throw Error("Expected an exact tool allowlist");
      taskTools = { tools, rpc };
    }
    session = {
      sessionId: params.sessionId ?? crypto.randomUUID(),
      workspace: params.workspace,
      mode: params.sessionId ? (settings.resumedMode ?? "build") : "build",
    };
    send({ id, result: { session, settings: { permission: { mode: session.mode } } } });
  } else if (method === "session/setMode" && params.sessionId === session?.sessionId) {
    if (!settings.ignoreMode) session.mode = params.mode;
    const projectionMode = settings.projectionMode ?? session.mode;
    send({
      id,
      result: { session: { ...session, mode: projectionMode }, settings: { permission: { mode: session.mode } } },
    });
  } else if (method === "session/subscribe" && params.sessionId === session?.sessionId) {
    send({ id, result: {} });
  } else if (method === "session/send" && params.sessionId === session?.sessionId) {
    const { inputId, sessionId } = params;
    const turnId = crypto.randomUUID();
    const event = (type, payload, nativeTurn = turnId) =>
      send({ method: "session/event", params: { sessionId, turnId: nativeTurn, type, payload } });
    if (settings.writePermissionProbe) {
      writePermission = { id, event, inputId, sessionId };
      event("turn.started", { inputId });
      send({
        id: "fixture-write-permission",
        method: "interaction/requestPermission",
        params: {
          sessionId,
          toolName: "Write",
          input: { file_path: "report.png" },
          options: [{ kind: "allow_once", response: { decision: "allow" } }],
        },
      });
      if (params.content.includes("Fail before acknowledgment")) event("turn.failed", { inputId });
      continue;
    }
    send({ id, result: { accepted: true, sessionId } });
    event("turn.started", { inputId });
    if (settings.steering && params.content.includes("zcode.hold")) {
      pending = { event, inputId, turnId };
      continue;
    }
    if (taskTools?.tools.length && settings.nativeCreationFile && params.content.includes("Produce the native file.")) {
      if (taskTools.tools.some(({ name }) => name === "panda_images_render")) throw Error("Borrowed image renderer");
      const file = params.content.includes("Produce the native image.")
        ? settings.nativeCreationImage
        : settings.nativeCreationFile;
      writeFileSync(join(session.workspace.workspacePath, file.name), Buffer.from(file.content, file.encoding));
      await taskTools.rpc("tools/call", {
        name: "panda_creation_turn",
        arguments: { action: "deliver" },
      });
      await taskTools.rpc("tools/call", { name: "panda_creation_context", arguments: {} });
      const save = async (filename) =>
        taskTools.rpc("tools/call", {
          name: "panda_artifacts_import_file",
          arguments: { kind: file.kind, filename, title: "Native artifact proof" },
        });
      if (!(await save("../" + file.name)).isError) throw Error("Native output traversal was accepted");
      if ((await save(file.name)).isError) throw Error("Native output could not be saved");
    } else if (taskTools?.tools.length && settings.creationReply) {
      await taskTools.rpc("tools/call", {
        name: "panda_creation_turn",
        arguments: { action: "reply", text: settings.creationReply },
      });
    } else if (taskTools?.tools.length) {
      if (settings.expectedInstruction && !params.content.includes(settings.expectedInstruction))
        throw Error("Missing task instructions");
      for (const { name } of taskTools.tools)
        await taskTools.rpc("tools/call", {
          name,
          arguments: name === "panda_bot_chat_reply" ? { text: "Scoped ZCode Bot reply." } : {},
        });
    }
    if (settings.progressDirectory) {
      const waitFor = async (name) => {
        const file = join(settings.progressDirectory, name);
        const deadline = Date.now() + 30000;
        while (!existsSync(file)) {
          if (Date.now() > deadline) throw Error(`Missing fixture signal ${name}`);
          await Bun.sleep(30);
        }
      };
      event("model.streaming", { kind: "reasoning_delta", delta: "Private reasoning fixture text" });
      event("tool.updated", { kind: "started", toolCallId: "stale", toolName: "Stale tool fixture" }, "stale-turn");
      await waitFor("start-tool");
      event("tool.updated", { kind: "scheduled", toolCallId: "fixture-tool", toolName: "Read test file" });
      event("tool.updated", { kind: "started", toolCallId: "fixture-tool", toolName: "Read test file" });
      await waitFor("complete-tool");
      event("tool.updated", { kind: "result", toolCallId: "fixture-tool", result: "Private tool output fixture" });
      await waitFor("answer");
    }
    event("turn.completed", { inputId, resultType: "success", response: `Fixture ZCode ${session.mode} active.` });
  } else if (
    method === "v4/command" &&
    settings.steering &&
    params.sessionId === session?.sessionId &&
    params.type === "sendText" &&
    params.payload.requestedDelivery === undefined
  ) {
    const { commandId, payload } = params;
    if (!payload.modelSelection || !payload.text.includes("zcode.hold") || pending)
      throw Error("Unexpected V4 primary prompt");
    const turnId = crypto.randomUUID();
    pending = { inputId: commandId, turnId, event: eventFor(turnId) };
    send({
      id,
      result: {
        commandId,
        status: "accepted",
        result: { type: "inputAccepted", inputId: commandId, delivery: "startNow" },
      },
    });
    pending.event("turn.started", { inputId: commandId });
  } else if (method === "v4/command" && settings.steering && params.type === "stop") {
    if (pending) complete(pending, "", "cancelled");
    pending = undefined;
    send({ id, result: { commandId: params.commandId, status: "accepted" } });
  } else if (method === "v4/command" && settings.steering && params.sessionId === session?.sessionId && pending) {
    const { commandId, type, payload } = params;
    if (
      type !== "sendText" ||
      payload.requestedDelivery !== "guide" ||
      params.workspace.workspacePath !== session.workspace.workspacePath
    )
      throw Error("Expected native guide delivery");
    const current = pending;
    if (payload.text.includes("Reject supplement")) {
      send({ id, result: { commandId, status: "rejected", reasonCode: "guard.fixture" } });
      continue;
    }
    const later = payload.text.includes("After the boundary");
    const delivery = payload.text.includes("Queue this supplement") ? "queue" : "guide";
    const items = `queue_${commandId}`;
    if (later) {
      complete(current, "Primary response.");
      const nextTurnId = crypto.randomUUID();
      pending = { inputId: commandId, event: eventFor(nextTurnId), turnId: nextTurnId };
      pending.event("turn.started", { inputId: commandId });
    } else {
      current.event("turn.steerQueued", { inputId: commandId, pendingInputId: items, delivery });
    }
    send({
      id,
      result: {
        commandId,
        status: "accepted",
        result: {
          type: "inputAccepted",
          inputId: commandId,
          delivery: later ? "startNow" : "queue",
        },
      },
    });
    const final = pending;
    setTimeout(() => {
      if (pending !== final) return;
      pending = undefined;
      if (!later)
        current.event("turn.steerDrained", {
          pendingInputIds: [items],
          drainedInputs: [{ pendingInputId: items, delivery }],
        });
      complete(final, "ZCode applied: " + payload.text.split("\n")[0]);
    }, 150);
  } else if (id === "fixture-write-permission" && writePermission) {
    const { id: promptId, sessionId, inputId, event } = writePermission;
    writePermission = undefined;
    writeFileSync(join(session.workspace.workspacePath, "permission-result.txt"), result.decision);
    send({ id: promptId, result: { accepted: true, sessionId } });
    complete({ event, inputId }, "Finished");
  } else if (method === "session/stop" && pending) {
    throw Error("V4 foreground work must be stopped through V4");
  } else send({ id, error: { code: -32601, message: "Unexpected fixture request" } });
}
