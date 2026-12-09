#!/usr/bin/env bun
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";
const config = JSON.parse(readFileSync(join(process.env.HOME, ".qwen/settings.json"), "utf8"));
const args = process.argv.slice(2);
const scoped = args.includes("--allowed-mcp-server-names");
if (
  args.slice(0, 4).join(" ") !== "--acp --safe-mode --approval-mode default" ||
  (args.length !== 4 && (!scoped || !config.creationCapabilityFixture))
)
  throw Error("Unexpected Qwen launch");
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
let heldPrompt;
let drainId = 1000;
let steeringDrains = new Set();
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
const reportedUsage = (usage) =>
  update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "" }, _meta: { usage } });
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
  if (steeringDrains.delete(id) && !method) {
    const value = JSON.parse(line);
    const content = value.result?.items?.flatMap((item) => item.content) ?? [];
    if (content.length && heldPrompt) {
      update({
        sessionUpdate: "agent_message_chunk",
        content: {
          type: "text",
          text:
            "Applied: " + content.find((block) => block.type === "text")?.text.split("\n\n<panda_session_skills>")[0],
        },
      });
      // A second drain for the same turn must not return the supplement a second time.
      const original = heldPrompt;
      heldPrompt = undefined;
      steeringDrains.add(++drainId);
      output({ id: drainId, method: "craft/drainMidTurnQueue", params: { sessionId: session.id } });
      output({ id: original, result: { stopReason: "end_turn" } });
    }
    continue;
  }
  if (method === "initialize")
    output({
      id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: "qwen-code", version: config.steeringVersion ?? "0.29.6" },
        agentCapabilities: {
          sessionCapabilities: { resume: {} },
          promptCapabilities: { image: true, embeddedContext: true },
          ...(scoped ? { mcpCapabilities: { http: true } } : {}),
        },
      },
    });
  else if (method === "session/new" || method === "session/resume") {
    session =
      method === "session/new"
        ? { id: randomUUID(), mode: "default", effort: config.progressDirectory ? "high" : "low", cwd: params.cwd }
        : JSON.parse(readFileSync(join(process.env.HOME, params.sessionId), "utf8"));
    writeFileSync(join(process.env.HOME, session.id), JSON.stringify(session));
    // Real Qwen can replay transcript usage on resume; it must not become a new turn charge.
    if (config.usageFixture && method === "session/resume") reportedUsage({ inputTokens: 9000, totalTokens: 9000 });
    output({ id, result: { sessionId: session.id, configOptions: options() } });
  } else if (method === "session/set_config_option") {
    if (params.configId === "mode") session.mode = params.value;
    if (params.configId === "reasoning_effort") session.effort = params.value;
    writeFileSync(join(process.env.HOME, session.id), JSON.stringify(session));
    output({ id, result: { configOptions: options() } });
  } else if (method === "craft/midTurnSendNow" && config.steeringFixture) {
    if (!heldPrompt) throw Error("Signal outside original turn");
    output({ id, result: {} });
    steeringDrains.add(++drainId);
    output({ id: drainId, method: "craft/drainMidTurnQueue", params: { sessionId: session.id } });
  } else if (method === "session/cancel" && config.steeringFixture) {
    const original = heldPrompt;
    heldPrompt = undefined;
    if (original) output({ id: original, result: { stopReason: "cancelled" } });
  } else if (method === "session/prompt") {
    if (
      config.steeringFixture === true ||
      (typeof config.steeringFixture === "string" &&
        params.prompt.some((part) => part.type === "text" && part.text.includes(config.steeringFixture)))
    ) {
      if (heldPrompt) throw Error("Concurrent session/prompt would cancel Qwen");
      heldPrompt = id;
      update({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Original Qwen turn" } });
      continue;
    }
    const hasImage = params.prompt.some((item) => item.type === "image" && item.mimeType === "image/png" && item.data);
    if (config.deliverableFixture && !hasImage) {
      const prompt = params.prompt.find((item) => item.type === "text").text;
      const expected = /Output directory: ("[^"\n]+")/.exec(prompt);
      if (!expected || !existsSync(JSON.parse(expected[1]))) throw Error("Missing deliverable workspace guidance");
      const { renderCreationSlides } = await import("../../src/server/creation/integration/rendering/native-slides.ts");
      const result = await renderCreationSlides(
        [
          { layout: "cover", title: "PandaForce", body: "A native presentation" },
          { layout: "content", title: "Delivery", body: "Slide two" },
        ],
        async () => {
          throw Error("Unexpected image");
        },
      );
      writeFileSync(join(session.cwd, "history.pptx"), result.bytes);
      for (const name of ["voice.wav", "video.mp4"])
        writeFileSync(join(session.cwd, name), readFileSync(join(config.deliverableFixture, name)));
      update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "完成：`history.pptx`，voice.wav，video.mp4。" },
      });
      output({ id, result: { stopReason: "end_turn", usage: { inputTokens: 18, outputTokens: 20, totalTokens: 38 } } });
      continue;
    }
    if (
      config.drawingFixture &&
      params.prompt.some((item) => item.type === "text" && /画一张图片|畫一張圖片|Draw a picture/.test(item.text))
    ) {
      const prompt = params.prompt.find((item) => item.type === "text").text;
      const expected = /Output directory: ("[^"\n]+")/.exec(prompt);
      if (!expected || !existsSync(JSON.parse(expected[1]))) throw Error("Missing drawing workspace guidance");
      const png = readFileSync(new URL("../../public/assets/panda-icon.png", import.meta.url));
      // Reproduce the native Qwen failure: generated files are in the conversation cwd,
      // but the answer reports only their ordinary relative filenames.
      writeFileSync(join(session.cwd, "greek-history.png"), png);
      writeFileSync(
        join(session.cwd, "greek-history.svg"),
        '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="green"/></svg>',
      );
      update({ sessionUpdate: "tool_call", toolCallId: "draw", title: "Render image", status: "in_progress" });
      update({ sessionUpdate: "tool_call_update", toolCallId: "draw", status: "completed" });
      update({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "图片已完成。\n文件位置：\n- `greek-history.png`\n- `greek-history.svg`" },
      });
      output({ id, result: { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 24, totalTokens: 44 } } });
      continue;
    }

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
    if (config.usageFixture) {
      const promptText = params.prompt.find((item) => item.type === "text")?.text ?? "";
      if (!promptText.includes("No measured usage")) {
        reportedUsage({ inputTokens: 100, outputTokens: 10, totalTokens: 110, cachedReadTokens: 5, thoughtTokens: 2 });
        // Context occupancy is an instantaneous gauge, not an additional token charge.
        update({ sessionUpdate: "usage_update", used: 13169, size: 262144 });
        reportedUsage({ inputTokens: "invalid", outputTokens: -1 });
        reportedUsage({ inputTokens: 200, outputTokens: 20, totalTokens: 220, cachedReadTokens: 10, thoughtTokens: 4 });
      }
      const usage = promptText.includes("Terminal receipt")
        ? { inputTokens: 300, outputTokens: 30, totalTokens: 330, cachedReadTokens: 15, thoughtTokens: 6 }
        : undefined;
      output({ id, result: { stopReason: "end_turn", ...(usage ? { usage } : {}) } });
    } else {
      output({ id, result: { stopReason: "end_turn", usage: { inputTokens: 20, outputTokens: 5, totalTokens: 25 } } });
    }
  } else if (id !== undefined) output({ id, error: { code: -32601, message: "Unsupported fixture method" } });
}
