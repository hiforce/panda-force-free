import { resolveTurnInfo, validateTurnAttachments } from "../../src/server/harness/turn-capabilities.js";
import { offeredPermissionModes } from "../../src/shared/harness/capabilities.js";
import { BUILTIN_HARNESS_KINDS, harnessPromptFailure } from "../../src/shared/harness/contracts.js";
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONSERVATIVE_CONTEXT_TOKENS,
  QWEN_CONNECTED_MAX_OUTPUT_TOKENS,
  evaluatePromptBudget,
  estimateTextTokens,
  estimateVisualTokens,
  resolveContextBudget,
} from "../../src/shared/harness/context-budget.js";
import {
  HarnessError,
  HarnessPromptError,
  type HarnessHistoryEvent,
  type HarnessRuntime,
} from "../../src/shared/harness/contracts.js";
import { AcpSessionSetup } from "../../src/server/harness/adapters/acp-session-setup.js";
import { createCodexHarnessAgent } from "../../src/server/harness/adapters/codex.js";
import { handoffContext } from "../../src/server/harness/context.js";
import { key, runKey, type StoredConversation, type StoredRun } from "../../src/server/harness/conversation-state.js";
import { prepareHarnessPrompt } from "../../src/server/harness/execution-prompt.js";
import { selectHarnessRecall } from "../../src/server/harness/execution-recall.js";
import type { HarnessAgent, HarnessAgentFactory, HarnessAgentInfo } from "../../src/server/harness/ports.js";
import { prepareProfileHome } from "../../src/server/harness/profile-configuration.js";
import { qwenCodeProfiles } from "../../src/server/harness/qwen-code-profile.js";
import { decode, save } from "../../src/server/harness/records.js";
import { openRegistryAgent, RuntimeObservations } from "../../src/server/harness/registry-agents.js";
import { HarnessRegistry, type HarnessProfile } from "../../src/server/harness/registry.js";
import { SQLiteHarnessMetadata } from "../../src/server/harness/storage/sqlite.js";
import { finishHarnessTurn } from "../../src/server/harness/turn-completion.js";
import { runtimeStatus } from "../../src/client/harness/settings-presentation.js";
import { serverTranslator } from "../../src/shared/i18n/server-translator.js";

const admin = { owner: "admin", administrator: true };

const sampleInfo: HarnessAgentInfo = {
  catalogPhase: "probe",
  protocol: "acp/1",
  capabilities: {
    text: true,
    imageInput: true,
    fileInput: false,
    tools: true,
    permissions: true,
    permissionModes: ["ask"],
    load: true,
    models: true,
    imageGeneration: "unknown",
  },
  models: [
    {
      id: "small-model",
      name: "Small Model",
      isDefault: true,
      efforts: [{ id: "medium", name: "Medium" }],
      contextTokens: 2048,
      maxOutputTokens: 512,
    },
  ],
  currentModel: "small-model",
  commands: [],
};

function runtimeFixture(revision = 1): HarnessRuntime {
  return {
    id: "test-rt",
    name: "Test Runtime",
    kind: "qwen-code",
    profileId: "test-profile",
    enabled: true,
    revision,
    defaultModel: "small-model",
    defaultEffort: null,
    access: "administrators",
    createdAt: 1000,
    updatedAt: 1000,
  };
}

test("REL-04: RuntimeObservations distinguishes fresh ready, stale TTL, prompt failures, task rejections, late probes and revision rotation", async () => {
  let clock = 10_000;
  const observations = new RuntimeObservations(() => clock, 60_000);
  const rt1 = runtimeFixture(1);

  expect(observations.status(observations.read(rt1.id, rt1.revision), true)).toBe("unknown");

  // Probe A starts first (gen 1) and stalls; Probe B starts second (gen 2) and succeeds.
  const tokenA = observations.begin(rt1.id, rt1.revision);
  const tokenB = observations.begin(rt1.id, rt1.revision);
  clock = 11_000;
  observations.opened(rt1, sampleInfo, true, tokenB);
  expect(observations.status(observations.read(rt1.id, rt1.revision), true)).toBe("ready");
  expect(observations.read(rt1.id, rt1.revision)?.lastVerifiedAt).toBe(11_000);

  // Late failure and late success from older Probe A (gen 1) must be fenced and ignored.
  clock = 12_000;
  observations.failed(rt1, new HarnessError("timeout", 504), tokenA);
  expect(observations.status(observations.read(rt1.id, rt1.revision), true)).toBe("ready");
  expect(observations.read(rt1.id, rt1.revision)?.error).toBeUndefined();

  // Task-level rejections (e.g. contextTooLarge, capabilityUnavailable, invalidInput) must NOT degrade runtime health.
  const tokenC = observations.begin(rt1.id, rt1.revision);
  for (const taskError of [
    new HarnessPromptError("contextTooLarge", false, 413),
    new HarnessError("capabilityUnavailable", 409),
    new HarnessError("invalidInput", 400),
    new HarnessError("busy", 409),
  ]) {
    observations.failed(rt1, taskError, tokenC);
    expect(observations.status(observations.read(rt1.id, rt1.revision), true)).toBe("ready");
    expect(observations.read(rt1.id, rt1.revision)?.error).toBeUndefined();
  }

  // Expiry moves observation from ready -> stale while preserving capability catalog.
  clock = 11_000 + 60_000;
  const staleObs = observations.read(rt1.id, rt1.revision);
  expect(observations.status(staleObs, true)).toBe("stale");
  expect(staleObs?.info?.models).toHaveLength(1);
  expect(staleObs?.lastVerifiedAt).toBe(11_000);

  // Verify UI status rendering in all 4 locales for stale status.
  for (const [locale, expectedText] of [
    ["en", "Needs recheck"],
    ["zh-CN", "需要重新检查"],
    ["zh-HK", "需要重新檢查"],
    ["zh-TW", "需要重新檢查"],
  ] as const) {
    const t = serverTranslator(locale);
    const html = runtimeStatus(t, {
      ...rt1,
      deployment: "local",
      status: "stale",
      lastVerifiedAt: 11_000,
      isDefault: false,
      models: sampleInfo.models,
      capabilities: sampleInfo.capabilities,
    });
    expect(html).toContain('data-status="stale"');
    expect(html).toContain(expectedText);
  }

  // Same-revision timeout / auth failure updates runtime health while retaining capability catalog.
  clock = 80_000;
  const tokenD = observations.begin(rt1.id, rt1.revision);
  observations.failed(rt1, new HarnessError("timeout", 504), tokenD);
  expect(observations.status(observations.read(rt1.id, rt1.revision), true)).toBe("unavailable");
  expect(observations.read(rt1.id, rt1.revision)?.error).toBe("timeout");
  expect(observations.read(rt1.id, rt1.revision)?.lastFailedAt).toBe(80_000);
  expect(observations.read(rt1.id, rt1.revision)?.info?.models).toHaveLength(1);

  // Late success from tokenC (older than tokenD) cannot overwrite newer failure.
  observations.verified(rt1, tokenC);
  expect(observations.status(observations.read(rt1.id, rt1.revision), true)).toBe("unavailable");

  // New revision (credential rotation) clears old failure, fences rev 1, and starts as stale until re-verified.
  const rt2 = runtimeFixture(2);
  observations.configured(rt2.id, rt2.revision, observations.read(rt1.id, rt1.revision));
  expect(observations.status(observations.read(rt2.id, rt2.revision), true)).toBe("stale");
  expect(observations.read(rt2.id, rt2.revision)?.error).toBeUndefined();
  observations.failed(rt1, new HarnessError("authentication", 401), tokenD);
  expect(observations.status(observations.read(rt2.id, rt2.revision), true)).toBe("stale");

  // Reconnect on rev 2 restores ready status.
  clock = 90_000;
  const tokenE = observations.begin(rt2.id, rt2.revision);
  observations.opened(rt2, sampleInfo, true, tokenE);
  expect(observations.status(observations.read(rt2.id, rt2.revision), true)).toBe("ready");
  expect(observations.read(rt2.id, rt2.revision)?.lastVerifiedAt).toBe(90_000);
});

test("REL-04: openRegistryAgent tracks prompt/cancel/close health failures without replaying and HarnessRegistry coalesces probes", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-b5-obs-"));
  const metadata = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
  let clock = 100_000;
  let createCalls = 0;
  let promptCalls = 0;
  let nextPromptError: Error | null = null;
  let nextCancelError: Error | null = null;
  const probeGate = Promise.withResolvers<void>();
  let holdFirstProbe = true;

  const factory: HarnessAgentFactory = {
    async create(): Promise<HarnessAgent> {
      createCalls++;
      return {
        initialize: async () => sampleInfo,
        async create(cwd) {
          if (holdFirstProbe) {
            holdFirstProbe = false;
            await probeGate.promise;
          }
          return { id: "native-1", cwd, info: sampleInfo };
        },
        load: async (id, cwd) => ({ id, cwd, info: sampleInfo }),
        async prompt() {
          promptCalls++;
          if (nextPromptError) throw nextPromptError;
          return { stopReason: "complete" };
        },
        async cancel() {
          if (nextCancelError) throw nextCancelError;
        },
        respondPermission: async () => {},
        close: async () => {},
      };
    },
  };

  const profile: HarnessProfile = {
    id: "test-profile",
    name: "Test Profile",
    kind: "qwen-code",
    deployment: "local",
    factory,
  };

  try {
    const registry = new HarnessRegistry(metadata, [profile], undefined, {
      now: () => clock,
      staleAfterMs: 30_000,
      probeCooldownMs: 10_000,
    });
    await registry.initialize();

    // Concurrent probes coalesce into a single CLI spawn.
    const p1 = registry.probe(admin, "test-profile", root);
    const p2 = registry.probe(admin, "test-profile", root);
    probeGate.resolve();
    const [cat1, cat2] = await Promise.all([p1, p2]);
    expect(createCalls).toBe(1);
    expect(cat1.runtimes[0]?.status).toBe("ready");
    expect(cat2.runtimes[0]?.status).toBe("ready");

    // allowCached probe skips redundant spawn within cooldown, then re-probes once stale.
    await registry.probe(admin, "test-profile", root, { allowCached: true });
    expect(createCalls).toBe(1);
    clock += 35_000;
    expect((await registry.catalog(admin)).runtimes[0]?.status).toBe("stale");
    await registry.probe(admin, "test-profile", root, { allowCached: true });
    expect(createCalls).toBe(2);
    expect((await registry.catalog(admin)).runtimes[0]?.status).toBe("ready");

    // Prompt task rejection keeps runtime ready; prompt timeout/disconnect marks unavailable without replay.
    const opened = await registry.agent(admin, "test-profile", "turn-1", root);
    const session = await opened.agent.create(root);
    nextPromptError = new HarnessPromptError("contextTooLarge", false, 413);
    await expect(
      opened.agent.prompt(
        session,
        { text: "hi", attachments: [], model: "small-model", effort: null, operationId: "op1" },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: "contextTooLarge" });
    expect(promptCalls).toBe(1);
    expect((await registry.catalog(admin)).runtimes[0]?.status).toBe("ready");

    nextPromptError = new HarnessError("timeout", 504);
    await expect(
      opened.agent.prompt(
        session,
        { text: "hi", attachments: [], model: "small-model", effort: null, operationId: "op2" },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(promptCalls).toBe(2);
    const afterTimeout = (await registry.catalog(admin)).runtimes[0];
    expect(afterTimeout?.status).toBe("unavailable");
    expect(afterTimeout?.error).toBe("timeout");

    // Cancel transport failure also reflects health error; subsequent successful prompt restores ready.
    nextCancelError = new HarnessError("authentication", 401);
    await expect(opened.agent.cancel(session)).rejects.toMatchObject({ code: "authentication" });
    expect((await registry.catalog(admin)).runtimes[0]?.status).toBe("authentication");

    nextPromptError = null;
    await opened.agent.prompt(
      session,
      { text: "hi", attachments: [], model: "small-model", effort: null, operationId: "op3" },
      async () => {},
    );
    expect((await registry.catalog(admin)).runtimes[0]?.status).toBe("ready");
    await opened.agent.close();

    // Direct openRegistryAgent close failure updates observation too.
    const obs = new RuntimeObservations(() => clock, 30_000);
    const failingClose = await openRegistryAgent(
      obs,
      {
        async create() {
          return {
            initialize: async () => sampleInfo,
            create: async (cwd) => ({ id: "n2", cwd, info: sampleInfo }),
            load: async (id, cwd) => ({ id, cwd, info: sampleInfo }),
            prompt: async () => ({ stopReason: "complete" }),
            cancel: async () => {},
            respondPermission: async () => {},
            close: async () => {
              throw new HarnessError("unavailable", 503);
            },
          };
        },
      },
      runtimeFixture(1),
      { owner: "admin", scopeId: "s1", cwd: root },
    );
    await failingClose.create(root);
    expect(obs.status(obs.read("test-rt", 1), true)).toBe("ready");
    await expect(failingClose.close()).rejects.toMatchObject({ code: "unavailable" });
    expect(obs.status(obs.read("test-rt", 1), true)).toBe("unavailable");
  } finally {
    metadata.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("REL-05: unified context budget separates provider/usage/configured/conservative windows, reserves output, and enforces text + visual limits", () => {
  const unknown = resolveContextBudget({});
  expect(unknown.source).toBe("conservative");
  expect(unknown.contextTokens).toBe(CONSERVATIVE_CONTEXT_TOKENS);
  expect(unknown.outputReserveTokens).toBe(4096);
  expect(unknown.inputTokenBudget).toBe(CONSERVATIVE_CONTEXT_TOKENS - 4096);

  const fromUsage = resolveContextBudget({
    tokenUsage: { modelContextWindow: 16_384, last: { inputTokens: 6000, outputTokens: 1000, totalTokens: 7000 } },
    sameNativeSession: true,
  });
  expect(fromUsage.source).toBe("usage");
  expect(fromUsage.contextTokens).toBe(16_384);
  expect(fromUsage.sessionUsedTokens).toBe(7000);
  expect(fromUsage.availableInputTokens).toBe(fromUsage.inputTokenBudget - 7000);

  // Server ceiling can tighten provider window, never inflate it.
  const clamped = resolveContextBudget({
    model: { contextTokens: 128_000, maxOutputTokens: 16_384 },
    configuredContextTokens: 8192,
  });
  expect(clamped.contextTokens).toBe(8192);
  expect(clamped.outputReserveTokens).toBeLessThanOrEqual(Math.floor(8192 * 0.4));

  // Small window distinguishes ASCII vs CJK tokens and rejects visual overflow with an actionable reason.
  expect(estimateTextTokens("你好世界".repeat(50))).toBeGreaterThan(estimateTextTokens("abcd".repeat(50)));
  const small = resolveContextBudget({ model: { contextTokens: 2048, maxOutputTokens: 512 } });
  expect(small.availableInputTokens).toBe(1536);
  expect(small.maxVisualTokens).toBe(768);
  expect(estimateVisualTokens([{ bytes: 100_000 }])).toBe(1024);
  expect(evaluatePromptBudget(small, "short", [{ bytes: 100_000 }])).toMatchObject({ ok: false, reason: "visual" });
  expect(evaluatePromptBudget(small, "你".repeat(2000))).toMatchObject({ ok: false, reason: "tokens" });
  expect(evaluatePromptBudget(small, "short prompt")).toMatchObject({ ok: true });
});

test("REL-05: ACP model discovery extracts contextTokens and maxOutputTokens uniformly", async () => {
  const setup = new AcpSessionSetup(
    {
      async request(method) {
        if (method === "initialize") {
          return {
            protocolVersion: 1,
            agentCapabilities: { promptCapabilities: { image: true } },
          };
        }
        if (method === "session/new") {
          return {
            sessionId: "acp-1",
            configOptions: [
              {
                id: "mode",
                currentValue: "default",
                options: [{ value: "default", name: "Default" }],
              },
              {
                id: "model",
                currentValue: "qwen-small",
                options: [
                  {
                    value: "qwen-small",
                    name: "Qwen Small",
                    _meta: { totalContextTokens: 8192, maxOutputTokens: 2048 },
                  },
                  {
                    value: "qwen-large",
                    name: "Qwen Large",
                    contextWindow: 65536,
                    maxTokens: 16384,
                  },
                ],
              },
            ],
          };
        }
        return {};
      },
    },
    { command: "mock", cwd: "/tmp", env: {} },
    { args: [], effortId: "thinking", permissionMode: "ask", permissionModes: ["ask"] },
  );
  const session = await setup.open("/tmp", undefined);
  expect(session.info?.models).toEqual([
    {
      id: "qwen-small",
      name: "Qwen Small",
      isDefault: true,
      efforts: [],
      defaultEffort: null,
      contextTokens: 8192,
      maxOutputTokens: 2048,
    },
    {
      id: "qwen-large",
      name: "Qwen Large",
      isDefault: false,
      efforts: [],
      contextTokens: 65536,
      maxOutputTokens: 16384,
    },
  ]);
});

test("REL-05: small-window prompt preparation rejects overflow before dispatch, compacts handoff with role/tool pairing, and drops optional recall visuals", async () => {
  const events: HarnessHistoryEvent[] = [
    {
      type: "message",
      seq: 1,
      message: {
        id: "u1",
        seq: 1,
        runId: "r1",
        role: "user",
        runtimeId: "test-rt",
        model: "small-model",
        text: "Check the repository build status.",
        attachments: [],
        status: "complete",
        createdAt: 1000,
      },
    },
    {
      type: "message",
      seq: 2,
      message: {
        id: "t1",
        seq: 2,
        runId: "r1",
        role: "tool",
        activity: { kind: "command", command: "bun run check" },
        runtimeId: "test-rt",
        model: "small-model",
        text: "bun run check",
        attachments: [],
        status: "complete",
        createdAt: 1010,
      },
    },
    {
      type: "message",
      seq: 3,
      message: {
        id: "a1",
        seq: 3,
        runId: "r1",
        role: "assistant",
        runtimeId: "test-rt",
        model: "small-model",
        text: "All checks passed cleanly.",
        attachments: [],
        status: "complete",
        createdAt: 1020,
      },
    },
    {
      type: "message",
      seq: 4,
      message: {
        id: "u2",
        seq: 4,
        runId: "r2",
        role: "user",
        runtimeId: "test-rt",
        model: "small-model",
        text: "Continue with the next task.",
        attachments: [],
        status: "complete",
        createdAt: 1030,
      },
    },
  ];

  // Handoff preserves roles and pairs tool activity onto its owning assistant run while obeying tight maxBytes.
  const handoff = handoffContext(events, {
    afterSeq: 0,
    exclude: ["u2"],
    earlierHistoryOmitted: false,
    maxBytes: 1200,
  });
  expect(handoff.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  expect(handoff.messages[1]?.tools).toEqual([{ kind: "command", label: "bun run check", status: "complete" }]);
  expect(Buffer.byteLength(JSON.stringify(handoff))).toBeLessThanOrEqual(1200);

  // prepareHarnessPrompt rejects oversized user input or multimodal attachment on a small window with contextTooLarge (dispatched=false).
  const baseOptions = {
    history: {
      window: async () => ({ events, truncated: false }),
      reference: async () => ({ path: "/tmp/h.jsonl", committedBytes: 100 }),
    },
    metadata: { read: async () => null },
    authorize: async () => {},
  } as unknown as Parameters<typeof prepareHarnessPrompt>[0];

  const baseConversation = {
    id: "conv-1",
    owner: "admin",
    projectId: null,
    cwd: "/tmp",
    title: "Small window",
    runtimeId: "test-rt",
    revision: 1,
    lastSeq: 4,
    historyBytes: 100,
    activeRunId: "r2",
    createdAt: 1000,
    updatedAt: 1030,
    archivedAt: null,
    bindings: [],
    permissions: [],
  };
  const baseRun = {
    id: "r2",
    conversationId: "conv-1",
    owner: "admin",
    requestId: "req-2",
    requestDigest: "d".repeat(64),
    runtimeId: "test-rt",
    model: "small-model",
    effort: null,
    status: "prepared" as const,
    epoch: "e1",
    leaseUntil: 99_999,
    userMessageId: "u2",
    assistantMessageId: "a2",
    createdAt: 1030,
    updatedAt: 1030,
  };

  // Normal prompt after compacted handoff succeeds on small window.
  const preparedOk = await prepareHarnessPrompt(baseOptions, admin, baseRun, {
    conversation: baseConversation,
    binding: undefined,
    sharedCodex: false,
    info: sampleInfo,
    agent: {} as HarnessAgent,
    native: { id: "n1", cwd: "/tmp", info: sampleInfo },
  });
  expect(preparedOk.budget.source).toBe("provider");
  expect(preparedOk.budget.availableInputTokens).toBe(1536);

  // Oversized text fails closed with contextTooLarge before dispatch.
  const hugeEvents: HarnessHistoryEvent[] = [
    ...events.slice(0, 3),
    {
      type: "message",
      seq: 4,
      message: {
        id: "u2",
        seq: 4,
        runId: "r2",
        role: "user",
        runtimeId: "test-rt",
        model: "small-model",
        text: "字".repeat(2500),
        attachments: [],
        status: "complete",
        createdAt: 1030,
      },
    },
  ];
  await expect(
    prepareHarnessPrompt(
      {
        ...baseOptions,
        history: {
          window: async () => ({ events: hugeEvents, truncated: false }),
          reference: async () => ({ path: "/tmp/h.jsonl", committedBytes: 100 }),
        },
      } as unknown as Parameters<typeof prepareHarnessPrompt>[0],
      admin,
      baseRun,
      {
        conversation: baseConversation,
        binding: undefined,
        sharedCodex: false,
        info: sampleInfo,
        agent: {} as HarnessAgent,
        native: { id: "n1", cwd: "/tmp", info: sampleInfo },
      },
    ),
  ).rejects.toMatchObject({ code: "contextTooLarge", dispatched: false, status: 413 });

  // selectHarnessRecall drops optional visual evidence on tight visual budget while preserving text memory.
  const tightRecall = await selectHarnessRecall(
    {
      retrieval: {
        recall: async () => [
          {
            id: "mem-1",
            key: "rule",
            value: "Keep deploys deterministic.",
            scope: "project",
            version: 1,
            sources: [],
            projectId: "proj-1",
            preview: { mimeType: "image/jpeg", base64: "A".repeat(400) },
          },
        ],
        recallMaterials: async () => [],
      },
    } as unknown as Parameters<typeof selectHarnessRecall>[0],
    {} as Parameters<typeof selectHarnessRecall>[1],
    baseConversation,
    sampleInfo,
    preparedOk,
  );
  expect(tightRecall.references).toHaveLength(1);
  expect(tightRecall.visualEvidence).toHaveLength(0);
  expect(tightRecall.promptText).toContain("Keep deploys deterministic.");
});

test("B5-01: per-operation observation tokens record post-probe failures/recoveries while fencing late old operations, old close, and old revisions", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-b5-01-"));
  const metadata = new SQLiteHarnessMetadata(join(root, "harness.sqlite"));
  let clock = 1000;
  let promptMode: "timeout" | "complete" | "gated-timeout" | "gated-complete" = "complete";
  let promptGate: PromiseWithResolvers<void> | null = null;
  let promptCalls = 0;
  let failClose = false;

  const factory: HarnessAgentFactory = {
    async create(): Promise<HarnessAgent> {
      return {
        initialize: async () => sampleInfo,
        create: async (cwd) => ({ id: "native-1", cwd, info: sampleInfo }),
        load: async (id, cwd) => ({ id, cwd, info: sampleInfo }),
        async prompt() {
          promptCalls++;
          if (promptMode === "timeout") throw new HarnessError("timeout", 504);
          if (promptMode === "gated-timeout") {
            await promptGate!.promise;
            throw new HarnessError("timeout", 504);
          }
          if (promptMode === "gated-complete") {
            await promptGate!.promise;
            return { stopReason: "complete" };
          }
          return { stopReason: "complete" };
        },
        cancel: async () => {},
        respondPermission: async () => {},
        async close() {
          if (failClose) throw new HarnessError("unavailable", 503);
        },
      };
    },
  };

  const profile: HarnessProfile = {
    id: "test-profile",
    name: "Test Profile",
    kind: "qwen-code",
    deployment: "local",
    factory,
  };

  try {
    const registry = new HarnessRegistry(metadata, [profile], undefined, {
      now: () => clock,
      staleAfterMs: 30_000,
      probeCooldownMs: 0,
    });
    await registry.initialize();

    // t=1000: Open session Agent A and create its native session.
    const opened = await registry.agent(admin, "test-profile", "conv-1", root);
    const session = await opened.agent.create(root);
    expect((await registry.catalog(admin)).runtimes[0]?.status).toBe("ready");

    // t=2000: A separate probe succeeds on the same runtime and revision.
    clock = 2000;
    await registry.probe(admin, "test-profile", root);
    expect((await registry.catalog(admin)).runtimes[0]).toMatchObject({ status: "ready", lastVerifiedAt: 2000 });

    // t=3000: A NEW prompt started AFTER the probe on Agent A times out -> MUST degrade catalog health.
    clock = 3000;
    promptMode = "timeout";
    await expect(
      opened.agent.prompt(
        session,
        { text: "hello", attachments: [], model: "small-model", effort: null, operationId: "op-timeout" },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(promptCalls).toBe(1);
    expect((await registry.catalog(admin)).runtimes[0]).toMatchObject({
      status: "unavailable",
      error: "timeout",
      lastFailedAt: 3000,
    });

    // t=4000: A subsequent prompt on Agent A succeeds -> MUST restore ready and refresh lastVerifiedAt.
    clock = 4000;
    promptMode = "complete";
    await opened.agent.prompt(
      session,
      { text: "recovered", attachments: [], model: "small-model", effort: null, operationId: "op-recover" },
      async () => {},
    );
    expect((await registry.catalog(admin)).runtimes[0]).toMatchObject({
      status: "ready",
      lastVerifiedAt: 4000,
    });
    expect((await registry.catalog(admin)).runtimes[0]?.error).toBeUndefined();

    // Opposite order: an older prompt started at t=5000 BEFORE a newer probe at t=6000 settles late with timeout -> MUST be fenced.
    clock = 5000;
    promptMode = "gated-timeout";
    promptGate = Promise.withResolvers<void>();
    const lateTimeout = opened.agent.prompt(
      session,
      { text: "slow", attachments: [], model: "small-model", effort: null, operationId: "op-late-fail" },
      async () => {},
    );
    clock = 6000;
    await registry.probe(admin, "test-profile", root);
    expect((await registry.catalog(admin)).runtimes[0]).toMatchObject({ status: "ready", lastVerifiedAt: 6000 });
    clock = 7000;
    promptGate.resolve();
    await expect(lateTimeout).rejects.toMatchObject({ code: "timeout" });
    expect((await registry.catalog(admin)).runtimes[0]).toMatchObject({ status: "ready", lastVerifiedAt: 6000 });
    expect((await registry.catalog(admin)).runtimes[0]?.error).toBeUndefined();

    // Opposite order: an older prompt started BEFORE a newer probe settles late with success -> MUST not overwrite lastVerifiedAt.
    clock = 8000;
    promptMode = "gated-complete";
    promptGate = Promise.withResolvers<void>();
    const lateSuccess = opened.agent.prompt(
      session,
      { text: "slow-ok", attachments: [], model: "small-model", effort: null, operationId: "op-late-ok" },
      async () => {},
    );
    clock = 9000;
    await registry.probe(admin, "test-profile", root);
    clock = 10_000;
    promptGate.resolve();
    await lateSuccess;
    expect((await registry.catalog(admin)).runtimes[0]).toMatchObject({ status: "ready", lastVerifiedAt: 9000 });

    // Closing an older connection after a newer probe must NOT clobber the newer probe's healthy status.
    failClose = true;
    clock = 11_000;
    await expect(opened.agent.close()).rejects.toMatchObject({ code: "unavailable" });
    expect((await registry.catalog(admin)).runtimes[0]).toMatchObject({ status: "ready", lastVerifiedAt: 9000 });

    // Revision rotation still fences all future operations from an older revision's agent.
    failClose = false;
    const obs = new RuntimeObservations(() => clock, 30_000);
    const rev1 = runtimeFixture(1);
    const rev2 = runtimeFixture(2);
    const oldRevAgent = await openRegistryAgent(obs, factory, rev1, { owner: "admin", scopeId: "r1", cwd: root });
    const oldRevSession = await oldRevAgent.create(root);
    obs.configured(rev2.id, rev2.revision, obs.read(rev1.id, rev1.revision));
    clock = 12_000;
    obs.opened(rev2, sampleInfo, true, obs.begin(rev2.id, rev2.revision));
    promptMode = "timeout";
    await expect(
      oldRevAgent.prompt(
        oldRevSession,
        { text: "old rev", attachments: [], model: "small-model", effort: null, operationId: "op-old-rev" },
        async () => {},
      ),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(obs.status(obs.read(rev2.id, rev2.revision), true)).toBe("ready");
    expect(obs.read(rev2.id, rev2.revision)?.error).toBeUndefined();
  } finally {
    metadata.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("B5-02: real finishHarnessTurn persists provenance-scoped context occupancy across SQLite reload, handles compaction and unknown occupancy, and isolates windows across sessions/models", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-b5-02-"));
  const dbPath = join(root, "harness.sqlite");
  let metadata = new SQLiteHarnessMetadata(dbPath);
  const convId = "11111111-1111-4111-8111-111111111111";
  const run1Id = "22222222-2222-4222-8222-222222222222";
  const run2Id = "33333333-3333-4333-8333-333333333333";

  try {
    const initialConversation: StoredConversation = {
      id: convId,
      owner: "admin",
      projectId: null,
      cwd: root,
      title: "Persistence",
      runtimeId: "test-rt",
      revision: 1,
      lastSeq: 2,
      historyBytes: 120,
      activeRunId: run1Id,
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
      bindings: [
        {
          runtimeId: "test-rt",
          nativeSessionId: "native-1",
          scopeId: convId,
          synchronizedSeq: 0,
          configurationRevision: 1,
        },
      ],
      permissions: [],
    };
    const run1: StoredRun = {
      id: run1Id,
      conversationId: convId,
      owner: "admin",
      requestId: "req-1",
      requestDigest: "a".repeat(64),
      runtimeId: "test-rt",
      model: "model-a",
      effort: null,
      status: "running",
      epoch: "epoch-1",
      leaseUntil: 99_999,
      userMessageId: "u1",
      assistantMessageId: "a1",
      createdAt: 1000,
      updatedAt: 1000,
    };
    await metadata.transaction(async (tx) => {
      await save(tx, key(convId), "conversation", "admin", initialConversation);
      await save(tx, runKey(run1Id), "run", "admin", run1);
    });

    // Real finishHarnessTurn writes cumulative billing usage AND provenance-scoped latest-request occupancy separately.
    await finishHarnessTurn(
      { metadata },
      {
        write: async (tx, conversation) => {
          await save(tx, key(conversation.id), "conversation", conversation.owner, conversation);
        },
        now: () => 4000,
        epoch: "epoch-1",
      },
      run1,
      "complete",
      undefined,
      {
        usage: { inputTokens: 6144, outputTokens: 1024, totalTokens: 7168 },
        context: { source: "provider", occupiedTokens: 4200, contextWindow: 8192 },
        nativeSessionId: "native-1",
        model: "model-a",
      },
    );

    // Reload from a fresh SQLite handle to verify durability.
    metadata.close();
    metadata = new SQLiteHarnessMetadata(dbPath);
    const reloaded = decode<StoredConversation>(await metadata.read(key(convId)))!;
    expect(reloaded.tokenUsage?.total?.totalTokens).toBe(7168);
    expect(reloaded.bindings[0]?.contextObservation).toEqual({
      source: "provider",
      occupiedTokens: 4200,
      contextWindow: 8192,
      runtimeId: "test-rt",
      nativeSessionId: "native-1",
      model: "model-a",
      updatedAt: 4000,
    });

    const events: HarnessHistoryEvent[] = [
      {
        type: "message",
        seq: 4,
        message: {
          id: "u2",
          seq: 4,
          runId: run2Id,
          role: "user",
          runtimeId: "test-rt",
          model: "model-a",
          text: "Next question",
          attachments: [],
          status: "complete",
          createdAt: 5000,
        },
      },
    ];
    const promptOptions = {
      history: {
        window: async () => ({ events, truncated: false }),
        reference: async () => ({ path: "/tmp/h.jsonl", committedBytes: 120 }),
      },
      metadata: { read: async () => null },
      authorize: async () => {},
    } as unknown as Parameters<typeof prepareHarnessPrompt>[0];
    const twoModelInfo: HarnessAgentInfo = {
      ...sampleInfo,
      models: [
        { id: "model-a", name: "Model A", isDefault: true, efforts: [] },
        { id: "model-b", name: "Model B", isDefault: false, efforts: [], contextTokens: 16_384 },
      ],
      currentModel: "model-a",
    };
    const nextRun: StoredRun = {
      ...run1,
      id: run2Id,
      model: "model-a",
      status: "prepared",
      userMessageId: "u2",
      assistantMessageId: "a2",
    };

    // Continuing the exact same runtime/session/model consumes persisted occupancy (4200, NOT billing 7168 or 0) and window (8192).
    const continued = await prepareHarnessPrompt(promptOptions, admin, nextRun, {
      conversation: reloaded,
      binding: reloaded.bindings[0],
      sharedCodex: false,
      info: twoModelInfo,
      agent: {} as HarnessAgent,
      native: { id: "native-1", cwd: root, info: twoModelInfo },
    });
    expect(continued.budget.source).toBe("usage");
    expect(continued.budget.contextTokens).toBe(8192);
    expect(continued.budget.occupancyKnown).toBe(true);
    expect(continued.budget.sessionUsedTokens).toBe(4200);
    expect(continued.budget.availableInputTokens).toBe(continued.budget.inputTokenBudget - 4200);

    // Switching model on the same native session MUST NOT inherit model-a's occupancy or window, and marks occupancy unknown.
    const switchedModel = await prepareHarnessPrompt(
      promptOptions,
      admin,
      { ...nextRun, model: "model-b" },
      {
        conversation: reloaded,
        binding: reloaded.bindings[0],
        sharedCodex: false,
        info: twoModelInfo,
        agent: {} as HarnessAgent,
        native: { id: "native-1", cwd: root, info: twoModelInfo },
      },
    );
    expect(switchedModel.budget.source).toBe("provider");
    expect(switchedModel.budget.contextTokens).toBe(16_384);
    expect(switchedModel.budget.occupancyKnown).toBe(false);
    expect(switchedModel.budget.sessionUsedTokens).toBe(0);
    expect(switchedModel.budget.unknownOccupancyReserveTokens).toBeGreaterThan(0);

    // Fresh session (sameNativeSession=false) MUST NEVER inherit an older session's 262,144 window or occupancy.
    const freshSessionBudget = resolveContextBudget({
      contextObservation: {
        source: "provider",
        occupiedTokens: 100_000,
        contextWindow: 262_144,
        runtimeId: "test-rt",
        nativeSessionId: "native-1",
        model: "model-a",
        updatedAt: 4000,
      },
      tokenUsage: { modelContextWindow: 262_144, last: { totalTokens: 100_000 } },
      identity: { runtimeId: "test-rt", nativeSessionId: "native-2", model: "model-a" },
      sameNativeSession: false,
    });
    expect(freshSessionBudget.source).toBe("conservative");
    expect(freshSessionBudget.contextTokens).toBe(CONSERVATIVE_CONTEXT_TOKENS);
    expect(freshSessionBudget.occupancyKnown).toBe(true);
    expect(freshSessionBudget.sessionUsedTokens).toBe(0);

    // Billing-only turn settlement (no context observation) overwrites prior occupancy with explicit unknown status.
    const run2Active: StoredRun = { ...nextRun, status: "running" };
    reloaded.activeRunId = run2Id;
    await metadata.transaction(async (tx) => {
      await save(tx, key(convId), "conversation", "admin", reloaded);
      await save(tx, runKey(run2Id), "run", "admin", run2Active);
    });
    await finishHarnessTurn(
      { metadata },
      {
        write: async (tx, conversation) => {
          await save(tx, key(conversation.id), "conversation", conversation.owner, conversation);
        },
        now: () => 6000,
        epoch: "epoch-1",
      },
      run2Active,
      "complete",
      undefined,
      {
        usage: { inputTokens: 9000, outputTokens: 1000, totalTokens: 10_000 },
        nativeSessionId: "native-1",
        model: "model-a",
      },
    );
    const afterUnknown = decode<StoredConversation>(await metadata.read(key(convId)))!;
    expect(afterUnknown.bindings[0]?.contextObservation?.source).toBe("unknown");
    const afterUnknownPrepared = await prepareHarnessPrompt(promptOptions, admin, nextRun, {
      conversation: afterUnknown,
      binding: afterUnknown.bindings[0],
      sharedCodex: false,
      info: twoModelInfo,
      agent: {} as HarnessAgent,
      native: { id: "native-1", cwd: root, info: twoModelInfo },
    });
    expect(afterUnknownPrepared.budget.occupancyKnown).toBe(false);
    expect(afterUnknownPrepared.budget.sessionUsedTokens).toBe(0);
    expect(afterUnknownPrepared.budget.unknownOccupancyReserveTokens).toBeGreaterThan(0);

    // Native compaction on Codex adapter resets pre-compaction occupancy to post-compaction footprint (or unknown if none follows).
    type Driver = import("../../src/shared/engine/contracts.js").EngineDriver;
    let listener: Parameters<Driver["subscribe"]>[0] | undefined;
    let emitPostCompactionUsage = true;
    const driver = {
      subscribe(fn: Parameters<Driver["subscribe"]>[0]) {
        listener = fn;
        return () => {};
      },
      sessions: { resume: async () => ({ id: "codex-thread", cwd: root }) },
      execute: async (method: string) => {
        if (method === "session.create") return { thread: { id: "codex-thread", cwd: root } };
        listener!({
          kind: "notification",
          envelope: {
            method: "thread/tokenUsage/updated",
            params: {
              threadId: "codex-thread",
              tokenUsage: {
                total: { totalTokens: 20_000 },
                last: { inputTokens: 11_000, outputTokens: 1000, totalTokens: 12_000 },
                modelContextWindow: 32_768,
              },
            },
          },
        });
        listener!({
          kind: "notification",
          envelope: { method: "thread/compacted", params: { threadId: "codex-thread" } },
        });
        if (emitPostCompactionUsage) {
          listener!({
            kind: "notification",
            envelope: {
              method: "thread/tokenUsage/updated",
              params: {
                threadId: "codex-thread",
                tokenUsage: {
                  total: { totalTokens: 22_000 },
                  last: { inputTokens: 1500, outputTokens: 300, totalTokens: 1800 },
                  modelContextWindow: 32_768,
                },
              },
            },
          });
        }
        listener!({
          kind: "notification",
          envelope: {
            method: "turn/completed",
            params: { threadId: "codex-thread", turn: { id: "turn-1", status: "completed" } },
          },
        });
        return { turn: { id: "turn-1", status: "completed" } };
      },
    } as unknown as Driver;
    const codexAgent = createCodexHarnessAgent(driver);
    const codexSession = await codexAgent.load("codex-thread", root);
    const compactedWithUsage = await codexAgent.prompt(
      codexSession,
      { text: "hi", attachments: [], model: null, effort: null, operationId: "op-compact-1" },
      async () => {},
    );
    expect(compactedWithUsage.context).toEqual({
      source: "provider",
      occupiedTokens: 1800,
      contextWindow: 32_768,
      compacted: true,
    });
    emitPostCompactionUsage = false;
    const compactedWithoutUsage = await codexAgent.prompt(
      codexSession,
      { text: "hi again", attachments: [], model: null, effort: null, operationId: "op-compact-2" },
      async () => {},
    );
    expect(compactedWithoutUsage.context).toEqual({
      source: "unknown",
      contextWindow: 32_768,
      compacted: true,
    });
    await codexAgent.close();
  } finally {
    metadata.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("B5-03: effective runtime output reserve matches generated Qwen settings, enforces reserves above 40% of window, and rejects ACP window overflow before dispatch", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-b5-03-"));
  try {
    // 1. ACP reports ONLY contextTokens=32768 (no maxOutputTokens), while runtime contextPolicy carries 16384 output limit.
    const setup = new AcpSessionSetup(
      {
        async request(method) {
          if (method === "initialize") {
            return { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false } } };
          }
          if (method === "session/new") {
            return {
              sessionId: "acp-qwen",
              configOptions: [
                { id: "mode", currentValue: "default", options: [{ value: "default", name: "Default" }] },
                {
                  id: "model",
                  currentValue: "qwen-32k",
                  options: [
                    { value: "qwen-32k", name: "Qwen 32K", _meta: { totalContextTokens: 32_768 } },
                    { value: "qwen-128k", name: "Qwen 128K", _meta: { totalContextTokens: 128_000 } },
                  ],
                },
              ],
            };
          }
          return {};
        },
      },
      { command: "mock", cwd: root, env: {} },
      {
        args: [],
        effortId: "reasoning_effort",
        permissionMode: "ask",
        permissionModes: ["ask"],
        contextPolicy: { maxOutputTokens: QWEN_CONNECTED_MAX_OUTPUT_TOKENS },
      },
    );
    const opened = await setup.open(root, undefined);
    expect(opened.info?.contextPolicy?.maxOutputTokens).toBe(QWEN_CONNECTED_MAX_OUTPUT_TOKENS);

    const makeEvents = (text: string): HarnessHistoryEvent[] => [
      {
        type: "message",
        seq: 1,
        message: {
          id: "u1",
          seq: 1,
          runId: "r1",
          role: "user",
          runtimeId: "qwen-rt",
          model: "qwen-32k",
          text,
          attachments: [],
          status: "complete",
          createdAt: 1000,
        },
      },
    ];
    const baseConversation: StoredConversation = {
      id: "conv-b5-03",
      owner: "admin",
      projectId: null,
      cwd: root,
      title: "Output reserve",
      runtimeId: "qwen-rt",
      revision: 1,
      lastSeq: 1,
      historyBytes: 100,
      activeRunId: "r1",
      createdAt: 1000,
      updatedAt: 1000,
      archivedAt: null,
      bindings: [],
      permissions: [],
    };
    const baseRun: StoredRun = {
      id: "r1",
      conversationId: "conv-b5-03",
      owner: "admin",
      requestId: "req-1",
      requestDigest: "b".repeat(64),
      runtimeId: "qwen-rt",
      model: "qwen-32k",
      effort: null,
      status: "prepared",
      epoch: "e1",
      leaseUntil: 99_999,
      userMessageId: "u1",
      assistantMessageId: "a1",
      createdAt: 1000,
      updatedAt: 1000,
    };

    // 70,000 ASCII chars (~20,097 tokens) + 16,384 effective output reserve > 32,768 window -> MUST reject with contextTooLarge!
    await expect(
      prepareHarnessPrompt(
        {
          history: {
            window: async () => ({ events: makeEvents("a".repeat(70_000)), truncated: false }),
            reference: async () => ({ path: "/tmp/h.jsonl", committedBytes: 100 }),
          },
          metadata: { read: async () => null },
          authorize: async () => {},
        } as unknown as Parameters<typeof prepareHarnessPrompt>[0],
        admin,
        baseRun,
        {
          conversation: baseConversation,
          binding: undefined,
          sharedCodex: false,
          info: opened.info!,
          agent: {} as HarnessAgent,
          native: opened,
        },
      ),
    ).rejects.toMatchObject({ code: "contextTooLarge", dispatched: false, status: 413 });

    // Switching to qwen-128k under the same 16,384 output policy accepts the same 70,000 ASCII chars cleanly.
    const largePrepared = await prepareHarnessPrompt(
      {
        history: {
          window: async () => ({ events: makeEvents("a".repeat(70_000)), truncated: false }),
          reference: async () => ({ path: "/tmp/h.jsonl", committedBytes: 100 }),
        },
        metadata: { read: async () => null },
        authorize: async () => {},
      } as unknown as Parameters<typeof prepareHarnessPrompt>[0],
      admin,
      { ...baseRun, model: "qwen-128k" },
      {
        conversation: baseConversation,
        binding: undefined,
        sharedCodex: false,
        info: opened.info!,
        agent: {} as HarnessAgent,
        native: opened,
      },
    );
    expect(largePrepared.budget.contextTokens).toBe(128_000);
    expect(largePrepared.budget.outputReserveTokens).toBe(16_384);
    expect(largePrepared.budget.inputTokenBudget).toBe(128_000 - 16_384);

    // Output limit > 40% of window (16,384 of 24,000 = 68%) is NEVER silently shrunk to 40%; output >= window fails closed.
    const highReserve = resolveContextBudget({
      model: { contextTokens: 24_000 },
      contextPolicy: { maxOutputTokens: 16_384 },
    });
    expect(highReserve.outputReserveTokens).toBe(16_384);
    expect(highReserve.inputTokenBudget).toBe(24_000 - 16_384);

    const impossibleReserve = resolveContextBudget({
      model: { contextTokens: 32_768 },
      contextPolicy: { contextTokens: 8192, maxOutputTokens: 16_384 },
    });
    expect(impossibleReserve.contextTokens).toBe(8192);
    expect(impossibleReserve.outputReserveTokens).toBe(16_384);
    expect(impossibleReserve.inputTokenBudget).toBe(0);
    expect(evaluatePromptBudget(impossibleReserve, "hi")).toMatchObject({ ok: false, reason: "tokens" });

    // 2. Real qwenCodeProfiles writes settings.json and exposes the exact same max_tokens via agent.initialize().contextPolicy.
    const settingsFile = join(root, "provider.json");
    await writeFile(
      settingsFile,
      JSON.stringify({
        modelProviders: {
          openai: [
            {
              id: "qwen4-local",
              envKey: "QWEN_CODE_API_KEY",
              generationConfig: {
                contextWindowSize: 32_768,
                samplingParams: { max_tokens: QWEN_CONNECTED_MAX_OUTPUT_TOKENS },
              },
            },
          ],
        },
      }),
      { mode: 0o600 },
    );
    const profiles = qwenCodeProfiles(root, {
      PATH: process.env.PATH,
      PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "qwen-policy",
          name: "Qwen policy fixture",
          command: join(import.meta.dir, "../support/qwen-acp-fixture.mjs"),
          settingsFile,
        },
      ]),
    });
    const agent = await profiles[0]!.factory.create(
      { ...runtimeFixture(1), id: "qwen-policy", profileId: "qwen-policy" },
      { owner: "admin", scopeId: "conv-policy", cwd: root },
    );
    try {
      const info = await agent.initialize();
      const home = await prepareProfileHome(root, "qwen-code", "qwen-policy", "admin", "conv-policy");
      const writtenPath = join(home, ".qwen", "settings.json");
      const written = JSON.parse(await readFile(writtenPath, "utf8")) as {
        modelProviders: { openai: Array<{ generationConfig: { samplingParams: { max_tokens: number } } }> };
      };
      const configuredMaxTokens = written.modelProviders.openai[0]!.generationConfig.samplingParams.max_tokens;
      expect(configuredMaxTokens).toBe(QWEN_CONNECTED_MAX_OUTPUT_TOKENS);
      expect(info.contextPolicy?.maxOutputTokens).toBe(configuredMaxTokens);
      expect(info.contextPolicy?.contextTokens).toBe(32_768);
    } finally {
      await agent.close();
    }

    // 3. ACP multi-call turn separates cumulative billing total (330) from latest single-call resident occupancy (200).
    const usageSettingsFile = join(root, "provider-usage.json");
    await writeFile(
      usageSettingsFile,
      JSON.stringify({
        usageFixture: true,
        modelProviders: { openai: [{ id: "qwen4-local", envKey: "QWEN_CODE_API_KEY" }] },
      }),
      { mode: 0o600 },
    );
    const usageProfiles = qwenCodeProfiles(root, {
      PATH: process.env.PATH,
      PANDA_FORCE_QWEN_CODE_HARNESS_PROFILES: JSON.stringify([
        {
          id: "qwen-usage-sep",
          name: "Qwen usage separation",
          command: join(import.meta.dir, "../support/qwen-acp-fixture.mjs"),
          settingsFile: usageSettingsFile,
        },
      ]),
    });
    const usageAgent = await usageProfiles[0]!.factory.create(
      { ...runtimeFixture(1), id: "qwen-usage-sep", profileId: "qwen-usage-sep" },
      { owner: "admin", scopeId: "conv-usage-sep", cwd: root },
    );
    try {
      const session = await usageAgent.create(root);
      const multiCall = await usageAgent.prompt(
        session,
        {
          text: "Measure multiple model requests",
          attachments: [],
          model: null,
          effort: null,
          operationId: "op-multi",
        },
        async () => {},
      );
      expect(multiCall.usage?.totalTokens).toBe(330);
      // ACP usage_update instantaneous gauge (13169 / 262144) is captured distinctly from cumulative turn billing (330).
      expect(multiCall.context).toEqual({
        source: "provider",
        occupiedTokens: 13_169,
        contextWindow: 262_144,
      });

      // Terminal-only billing receipt without usage_update or per-call updates MUST NOT fabricate resident occupancy.
      const terminalOnly = await usageAgent.prompt(
        session,
        {
          text: "No measured usage Terminal receipt",
          attachments: [],
          model: null,
          effort: null,
          operationId: "op-terminal-only",
        },
        async () => {},
      );
      expect(terminalOnly.usage?.totalTokens).toBe(330);
      expect(terminalOnly.context).toBeUndefined();
    } finally {
      await usageAgent.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("B5-04: handoffContext strictly obeys maxBytes after JSON escaping across quotes, backslashes, control chars, CJK, emoji, long attachments and tools", () => {
  const cases: Array<{
    name: string;
    maxBytes: number;
    text: string;
    attachments?: Array<{ id: string; name: string; kind: "file" | "image"; mimeType: string; bytes: number }>;
    tools?: string[];
  }> = [
    { name: "alternating quotes and backslashes", maxBytes: 1200, text: '\\"'.repeat(1000) },
    { name: "control chars and newlines", maxBytes: 1200, text: "\u0000\u0007\u001f\n\r\t".repeat(400) },
    { name: "CJK text", maxBytes: 1200, text: "上下文交接测试内容".repeat(300) },
    { name: "emoji surrogate pairs", maxBytes: 512, text: "😀🚀👨‍👩‍👧‍👦".repeat(200) },
    {
      name: "long attachment names and tools",
      maxBytes: 1200,
      text: 'Result with "quoted" \\path\\ details '.repeat(80),
      attachments: [
        {
          id: "att-1",
          name: 'very-"long"-\\name\\-'.repeat(60) + ".txt",
          kind: "file",
          mimeType: "text/plain",
          bytes: 42,
        },
        { id: "att-2", name: "second-".repeat(80) + ".png", kind: "image", mimeType: "image/png", bytes: 99 },
      ],
      tools: ['bun run check --filter "all\\quoted"', "git status --short && echo '\\u0000'", "cat package.json"],
    },
  ];

  for (const item of cases) {
    const events: HarnessHistoryEvent[] = [];
    let seq = 1;
    for (const [index, command] of (item.tools ?? []).entries()) {
      events.push({
        type: "message",
        seq,
        message: {
          id: `tool-${index}`,
          seq,
          runId: "run-1",
          role: "tool",
          activity: { kind: "command", command },
          runtimeId: "test-rt",
          model: "small-model",
          text: command,
          attachments: [],
          status: "complete",
          createdAt: 1000 + seq,
        },
      });
      seq++;
    }
    events.push({
      type: "message",
      seq,
      message: {
        id: "a1",
        seq,
        runId: "run-1",
        role: "assistant",
        runtimeId: "test-rt",
        model: "small-model",
        text: item.text,
        attachments: item.attachments ?? [],
        status: "complete",
        createdAt: 2000,
      },
    });

    const handoff = handoffContext(events, {
      afterSeq: 0,
      exclude: [],
      earlierHistoryOmitted: false,
      maxBytes: item.maxBytes,
    });
    const serialized = JSON.stringify(handoff);
    expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(item.maxBytes);
    expect(handoff.clipped).toBe(true);
    expect(handoff.messages).toHaveLength(1);
    expect(handoff.messages[0]!.role).toBe("assistant");
    expect(handoff.messages[0]!.content.length).toBeGreaterThan(0);
    // Ensure truncation never creates lone UTF-16 surrogates.
    expect(handoff.messages[0]!.content.isWellFormed()).toBe(true);
  }
});

test("B5-R2-01: smaller provenance-matched native session window tightens larger catalog window without allowing reverse inflation or cross-scope leakage", async () => {
  const identity = { runtimeId: "test-rt", nativeSessionId: "native-1", model: "model-128k" };
  const observation8k = {
    source: "provider" as const,
    occupiedTokens: 2000,
    contextWindow: 8192,
    runtimeId: "test-rt",
    nativeSessionId: "native-1",
    model: "model-128k",
    updatedAt: 5000,
  };

  // 1. Catalog 128K + same-session native observation 8K -> effective window tightens to 8K and rejects overflow before dispatch.
  const tightened = resolveContextBudget({
    model: { id: "model-128k", contextTokens: 131_072, maxOutputTokens: 4096 },
    contextObservation: observation8k,
    identity,
    sameNativeSession: true,
  });
  expect(tightened.contextTokens).toBe(8192);
  expect(tightened.source).toBe("usage");
  expect(tightened.occupancyKnown).toBe(true);
  expect(tightened.sessionUsedTokens).toBe(2000);

  const events: HarnessHistoryEvent[] = [
    {
      type: "message",
      seq: 2,
      message: {
        id: "u2",
        seq: 2,
        runId: "r2",
        role: "user",
        runtimeId: "test-rt",
        model: "model-128k",
        text: "a".repeat(40_000),
        attachments: [],
        status: "complete",
        createdAt: 6000,
      },
    },
  ];
  const info128k: HarnessAgentInfo = {
    ...sampleInfo,
    models: [
      {
        id: "model-128k",
        name: "Model 128K",
        isDefault: true,
        efforts: [],
        contextTokens: 131_072,
        maxOutputTokens: 4096,
      },
    ],
    currentModel: "model-128k",
  };
  const binding = {
    runtimeId: "test-rt",
    nativeSessionId: "native-1",
    scopeId: "conv-r2-01",
    synchronizedSeq: 1,
    configurationRevision: 1,
    contextObservation: observation8k,
  };
  await expect(
    prepareHarnessPrompt(
      {
        history: {
          window: async () => ({ events, truncated: false }),
          reference: async () => ({ path: "/tmp/h.jsonl", committedBytes: 120 }),
        },
        metadata: { read: async () => null },
        authorize: async () => {},
      } as unknown as Parameters<typeof prepareHarnessPrompt>[0],
      admin,
      {
        id: "r2",
        conversationId: "conv-r2-01",
        owner: "admin",
        requestId: "req-r2",
        requestDigest: "c".repeat(64),
        runtimeId: "test-rt",
        model: "model-128k",
        effort: null,
        status: "prepared",
        epoch: "e1",
        leaseUntil: 99_999,
        userMessageId: "u2",
        assistantMessageId: "a2",
        createdAt: 6000,
        updatedAt: 6000,
      },
      {
        conversation: {
          id: "conv-r2-01",
          owner: "admin",
          projectId: null,
          cwd: "/tmp",
          title: "Window tightening",
          runtimeId: "test-rt",
          revision: 1,
          lastSeq: 2,
          historyBytes: 120,
          activeRunId: "r2",
          createdAt: 1000,
          updatedAt: 6000,
          archivedAt: null,
          bindings: [binding],
          permissions: [],
        },
        binding,
        sharedCodex: false,
        info: info128k,
        agent: {} as HarnessAgent,
        native: { id: "native-1", cwd: "/tmp", info: info128k },
      },
    ),
  ).rejects.toMatchObject({ code: "contextTooLarge", dispatched: false, status: 413 });

  // 2. Catalog 8K + same-session native observation 128K -> stays at 8K (never inflates).
  const noInflation = resolveContextBudget({
    model: { id: "model-128k", contextTokens: 8192, maxOutputTokens: 2048 },
    contextObservation: { ...observation8k, contextWindow: 131_072 },
    identity,
    sameNativeSession: true,
  });
  expect(noInflation.contextTokens).toBe(8192);
  expect(noInflation.source).toBe("provider");

  // 3. Operator/server cap smaller than both catalog and native observation wins while preserving explicit output reserve.
  const operatorTightened = resolveContextBudget({
    model: { id: "model-128k", contextTokens: 131_072 },
    contextPolicy: { contextTokens: 6144, maxOutputTokens: 2048 },
    contextObservation: observation8k,
    identity,
    sameNativeSession: true,
  });
  expect(operatorTightened.contextTokens).toBe(6144);
  expect(operatorTightened.outputReserveTokens).toBe(2048);
  expect(operatorTightened.inputTokenBudget).toBe(6144 - 2048);
  expect(operatorTightened.availableInputTokens).toBe(6144 - 2048 - 2000);

  // 4. Observation from a different session, runtime, or model NEVER tightens or contaminates this turn.
  for (const mismatch of [
    { ...identity, nativeSessionId: "native-other" },
    { ...identity, runtimeId: "other-rt" },
    { ...identity, model: "other-model" },
  ]) {
    const isolated = resolveContextBudget({
      model: { id: mismatch.model, contextTokens: 131_072, maxOutputTokens: 4096 },
      contextObservation: observation8k,
      identity: mismatch,
      sameNativeSession: true,
    });
    expect(isolated.contextTokens).toBe(131_072);
    expect(isolated.source).toBe("provider");
    expect(isolated.occupancyKnown).toBe(false);
    expect(isolated.sessionUsedTokens).toBe(0);
  }
});

test("session permissions and model input limits apply to initial and steering attachments across providers", () => {
  const image = {
    id: "ref",
    kind: "image" as const,
    name: "ref.png",
    mimeType: "image/png",
    bytes: 32,
    path: "ref.png",
  };
  const textOnly = { ...sampleInfo, models: sampleInfo.models.map((m) => ({ ...m, imageInput: false })) };
  for (const kind of [...BUILTIN_HARNESS_KINDS, "example-provider"]) {
    const turn = resolveTurnInfo(kind, textOnly, {}, "ask");
    expect(() => validateTurnAttachments(turn.capabilities, [image])).toThrow("capabilityUnavailable");
    expect(() =>
      validateTurnAttachments(resolveTurnInfo(kind, sampleInfo, {}, "ask").capabilities, [image]),
    ).not.toThrow();
    expect(() => resolveTurnInfo(kind, sampleInfo, {}, "full-access")).toThrow("capabilityUnavailable");
    expect(() => resolveTurnInfo(kind, sampleInfo, { effort: "unavailable" }, "ask")).toThrow("invalidInput");
  }
  expect(offeredPermissionModes({ permissionModes: ["ask", "ask", "plan"] })).toEqual(["ask", "plan"]);
  expect(sampleInfo.capabilities.imageInput).toBe(true);
});

test("adapter failures preserve uncertain delivery and suppress native details", () => {
  const dispatched = new HarnessPromptError("timeout", true, 504);
  expect(HarnessPromptError.beforeDispatch(dispatched)).toBe(dispatched);
  expect(harnessPromptFailure(dispatched, false)).toEqual({ uncertain: true, code: "timeout" });
  expect(harnessPromptFailure(Error("private"), true)).toEqual({ uncertain: true, code: "deliveryUncertain" });
  expect(harnessPromptFailure(HarnessPromptError.beforeDispatch(Error("private")), true)).toEqual({
    uncertain: false,
    code: "unavailable",
  });
  expect(HarnessPromptError.beforeDispatch(new HarnessError("authentication", 401))).toMatchObject({
    dispatched: false,
    status: 401,
    code: "authentication",
  });
});
