import { HarnessError, HarnessPromptError } from "../../shared/harness/contracts.js";
import type { Execution, HarnessConversationOptions, StoredConversation } from "./conversation-state.js";
import type { HarnessConversationStore } from "./conversation-store.js";
import { isLegacyCodexRuntimeId } from "./legacy-codex-compat.js";
import type { HarnessPrompt } from "./ports.js";
import type { HarnessPrincipal } from "./registry.js";

export async function usesSharedCodex(
  options: Pick<HarnessConversationOptions, "sharedCodex" | "memory">,
  conversation: StoredConversation,
  runtimeId: string,
) {
  const memory = options.memory;
  if (
    !options.sharedCodex ||
    !memory ||
    !isLegacyCodexRuntimeId(runtimeId) ||
    !conversation.projectId ||
    conversation.memoryPrivate ||
    conversation.memorySafeThroughSeq !== undefined ||
    conversation.bindings.some(({ memoryReferences }) => Boolean(memoryReferences?.length))
  )
    return false;
  const scoped = await memory.sources.recallScope(conversation);
  if (!scoped || scoped.projectId !== conversation.projectId) return false;
  const [project, session] = await Promise.all([
    memory.policies.policy(conversation.owner, scoped.projectId),
    memory.sources.source(conversation.id),
  ]);
  return !project.write && !project.recall && session.write !== true && session.recall !== true;
}

type NativeOptions = Pick<HarnessConversationOptions, "registry" | "sharedCodex" | "memory">;

export async function openHarnessTurn(
  options: NativeOptions,
  records: Pick<HarnessConversationStore, "owned">,
  principal: HarnessPrincipal,
  execution: Execution,
  attachments: HarnessPrompt["attachments"],
  stopped: () => boolean,
) {
  const run = execution.run;
  const conversation = await records.owned(principal, run.conversationId);
  const permissionMode = run.permissionMode ?? "ask";
  // An authorized host conversation with recall uses a disposable thread. Keep recalled
  // content out of the host's persistent session catalog and rebuild context from receipts.
  const ephemeralHost = Boolean(
    principal.administrator &&
    options.sharedCodex &&
    options.memory &&
    run.memoryProjectId &&
    run.memoryProjectId === conversation.projectId &&
    isLegacyCodexRuntimeId(run.runtimeId) &&
    (await options.memory.policies.policy(conversation.owner, run.memoryProjectId)).recall,
  );
  const sharedCodex = ephemeralHost || (await usesSharedCodex(options, conversation, run.runtimeId));
  const { agent } = await options.registry.agent(principal, run.runtimeId, conversation.id, conversation.cwd, {
    permissionMode,
    persistentConversation: !ephemeralHost,
    sharedCodex,
  });
  execution.agent = agent;
  if (stopped() || execution.cancelled) return null;
  const initialInfo = await agent.initialize();
  const memory = options.memory;
  const previousBinding =
    !ephemeralHost && initialInfo.capabilities.load
      ? conversation.bindings.find(
          (value) =>
            !value.ephemeralHost && value.runtimeId === run.runtimeId && Boolean(value.sharedCodex) === sharedCodex,
        )
      : undefined;
  let binding =
    previousBinding &&
    (!memory ||
      ((await memory.receipts.bindingIsCurrent(conversation, previousBinding.memoryReferences ?? [])) &&
        (previousBinding.memoryReferences?.length ?? 0) < 32 &&
        (!previousBinding.memoryReferences?.length ||
          run.memoryUserSeq === undefined ||
          (await memory.sources.acceptsTurn(conversation.id, run.memoryUserSeq)))))
      ? previousBinding
      : undefined;
  if (permissionMode !== "ask" && !initialInfo.capabilities.permissionModes?.includes(permissionMode))
    throw new HarnessPromptError("capabilityUnavailable", false, 409);
  const settings = {
    permissionMode,
    model: run.model,
    memoryLookup: Boolean(run.memoryProjectId),
  };
  const loaded = binding
    ? await agent.load(binding.nativeSessionId, conversation.cwd, settings).catch((error: unknown) => {
        if (!(error instanceof HarnessError && error.code === "notFound")) throw error;
        binding = undefined;
        return undefined;
      })
    : undefined;
  const native = loaded ?? (await agent.create(conversation.cwd, settings));
  execution.native = native;
  if (execution.cancelled) return null;
  const info = native.info ?? initialInfo;
  const chosenModel = run.model
    ? info.models.find((model) => model.id === run.model)
    : info.models.find((model) => model.id === info.currentModel);
  if (
    (run.model && !chosenModel) ||
    (run.effort && chosenModel && !chosenModel.efforts.some((effort) => effort.id === run.effort))
  )
    throw new HarnessPromptError("invalidInput", false, 400);
  for (const attachment of attachments)
    if (!(attachment.kind === "image" ? info.capabilities.imageInput : info.capabilities.fileInput))
      throw new HarnessError("capabilityUnavailable", 409);

  return { conversation, sharedCodex, ephemeralHost, native, info, binding, agent };
}

type Opened = NonNullable<Awaited<ReturnType<typeof openHarnessTurn>>>;
export type OpenedHarnessTurn = Omit<Opened, "ephemeralHost"> & { ephemeralHost?: boolean };
