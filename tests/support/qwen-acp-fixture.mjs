#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
if (process.argv.slice(2).join(" ") !== "--acp --safe-mode --approval-mode default")
  throw Error("Unexpected Qwen launch");
const config = JSON.parse(readFileSync(join(process.env.HOME, ".qwen/settings.json"), "utf8"));
if (config.env || !config.modelProviders.openai[0]) throw Error("Unexpected provider settings");
if (
  config.general?.enableAutoUpdate !== false ||
  config.privacy?.usageStatisticsEnabled !== false ||
  config.agents?.crossSessionMessaging !== false ||
  config.tools?.workflowsEnabled !== false
)
  throw Error("Missing managed Qwen policy");
const modelId = config.modelProviders.openai[0].id + "(openai)";
let session;
const output = (body) => console.log(JSON.stringify({ jsonrpc: "2.0", ...body }));
const options = () => [
  { id: "model", currentValue: modelId, options: [{ value: modelId, name: "Qwen Local" }] },
  {
    id: "mode",
    currentValue: session.mode,
    options: ["default", "plan", "auto-edit", "auto", ...(config.hideFullAccess ? [] : ["yolo"])].map((v) => ({
      value: v,
      name: v,
    })),
  },
  {
    id: "reasoning_effort",
    currentValue: session.effort,
    options: ["none", "low", "high"].map((v) => ({ value: v, name: v })),
  },
];
const update = (update) => output({ method: "session/update", params: { sessionId: session.id, update } });
async function waitForMarker(name) {
  if (!config.progressDirectory) return;
  const deadline = Date.now() + 45000;
  while (!existsSync(join(config.progressDirectory, name))) {
    if (Date.now() > deadline) throw Error("Fixture progress gate timed out");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params } = JSON.parse(line);
  if (method === "initialize")
    output({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "qwen-code", version: "0.29.6" },
        agentCapabilities: {
          sessionCapabilities: { resume: {} },
          promptCapabilities: { image: true, embeddedContext: true },
        },
      },
    });
  else if (method === "session/new" || method === "session/resume") {
    session =
      method === "session/new"
        ? { id: randomUUID(), mode: "default", effort: config.progressDirectory ? "high" : "low" }
        : JSON.parse(readFileSync(join(process.env.HOME, params.sessionId), "utf8"));
    writeFileSync(join(process.env.HOME, session.id), JSON.stringify(session));
    output({ id, result: { sessionId: session.id, configOptions: options() } });
  } else if (method === "session/set_config_option") {
    if (params.configId === "mode") session.mode = params.value;
    if (params.configId === "reasoning_effort") session.effort = params.value;
    writeFileSync(join(process.env.HOME, session.id), JSON.stringify(session));
    output({ id, result: { configOptions: options() } });
  } else if (method === "session/prompt") {
    const hasImage = params.prompt.some((item) => item.type === "image" && item.mimeType === "image/png" && item.data);
    if (session.effort === "high") {
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Model reasoning fixture" } });
      if (config.progressDirectory) {
        await waitForMarker("continue");
        update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: " — more reasoning" } });
        await waitForMarker("answer");
      }
    }
    update({
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: hasImage ? "Image received" : config.permissionFixture ? "Qwen mode: " + session.mode : "Qwen reply",
      },
    });
    output({ id, result: { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } } });
  } else if (id !== undefined) output({ id, error: { code: -32601, message: "Unsupported fixture method" } });
}
