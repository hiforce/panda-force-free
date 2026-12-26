import { randomUUID } from "node:crypto";
import type { ApplicationRunScope, ApplicationToolCall } from "../../../shared/engine/application-tools.js";
import type { EngineQuestion } from "../../../shared/engine/questions.js";
import { CreationError, type CreationExecution, type CreationTaskSpec } from "../contracts.js";
import { documentCreationTools, CREATE_DOCUMENT_TOOL } from "../document-tools.js";
import { DOCUMENT_DESTINATIONS_TOOL, type CreationDocumentDestinations } from "../document-destinations.js";
import { FILE_DIRECTORY_TOOL, type CreationFileDirectories } from "../file-directories.js";
import type { CreationInputSnapshot } from "../input.js";
import { creationPreviousPaged } from "../run-input.js";
import type { CreationOutputs } from "../outputs.js";
import type { CreationProgressStore } from "../ports.js";
import type { CreationClaim, CreationRunTasks } from "./contracts.js";
import type { creationDialogue } from "./dialogue.js";
import type { CreationRendering } from "./rendering.js";
import { latestCreationUpdateId } from "./interaction-context.js";
import { creationInteractionTools } from "./interaction-tools.js";
import { creationToolActivity } from "./activity.js";

export function createCreationExecutionTools(options: {
  guidance: import("../run-input.js").CreationGuidance;
  tasks: CreationRunTasks;
  outputs: CreationOutputs;
  authorize(owner: string, projectId: string): Promise<void>;
  now(): number;
  diagnostic(error: unknown): void;
  progress?: CreationProgressStore;
  userMessages?: import("../messages/service.js").CreationMessages;
  materials?: import("../materials.js").CreationMaterialPort;
  goals?: import("../goals/contracts.js").CreationGoalStore;
  destinations?: CreationDocumentDestinations;
  directories?: CreationFileDirectories;
  rendering?: CreationRendering;
}) {
  return {
    guidance: options.guidance,
    hasDestinations: Boolean(options.destinations),
    hasDirectories: Boolean(options.directories),
    async open(
      lease: CreationClaim["lease"],
      task: CreationTaskSpec,
      input: CreationInputSnapshot,
      signal: AbortSignal,
      dialogue: ReturnType<typeof creationDialogue>,
      imageCapacityExhausted?: () => void,
    ) {
      let execution: CreationExecution | null = null;
      let nativeOutput: ((filename: string) => Promise<Buffer>) | undefined;
      function binding(scope: ApplicationRunScope) {
        if (!execution || execution.sessionId !== scope.sessionId || execution.runId !== scope.runId)
          throw new CreationError("leaseLost");
        return execution;
      }
      const boundExecution = (call: ApplicationToolCall) => ({ ...binding(call) });
      const active = async (call: ApplicationToolCall) => {
        signal.throwIfAborted();
        await options.authorize(lease.owner, task.projectId);
        await options.tasks.assertExecution(boundExecution(call), options.now());
        signal.throwIfAborted();
      };
      const interaction = creationInteractionTools(
        lease,
        input,
        options.tasks,
        () => execution,
        options.userMessages,
        options.materials,
        options.goals,
        task.target.locale,
        options.now,
        options.guidance.text,
      );
      const legacySave = input.outputType === undefined && !input.recoveryFrom && !creationPreviousPaged(input);
      const tools = documentCreationTools(
        lease,
        options.tasks,
        options.outputs,
        options.now,
        () => {
          const receipt = interaction.receipt();
          return { ...receipt, ready: dialogue.delivering() && (legacySave || receipt.ready) };
        },
        options.destinations,
        options.directories,
      );
      const media =
        input.outputType === undefined
          ? undefined
          : await options.rendering?.open({
              task,
              input,
              signal,
              execution: boundExecution,
              imageCapacityExhausted,
              readNativeFile: async (filename) => {
                if (!nativeOutput) throw new CreationError("unavailable");
                return nativeOutput(filename);
              },
              active,
              assert: async (call) => {
                await active(call);
                const receipt = interaction.receipt();
                if (!dialogue.delivering() || !receipt.ready) throw new CreationError("conflict");
                const context = (await options.userMessages?.context(lease.owner, lease.taskId)) || [];
                const goal = await options.goals?.read(lease.owner, lease.taskId);
                if (
                  receipt !== interaction.receipt() ||
                  !dialogue.delivering() ||
                  latestCreationUpdateId(context, lease.taskId) !== receipt.contextVersion ||
                  goal?.at !== receipt.goalVersion
                )
                  throw new CreationError("conflict");
                return {
                  ...boundExecution(call),
                  ...(receipt.contextVersion ? { contextVersion: receipt.contextVersion } : {}),
                  ...(receipt.goalVersion === undefined ? {} : { goalVersion: receipt.goalVersion }),
                };
              },
            });
      return {
        binding,
        saveSingleImage: media?.saveSingleImage,
        definitions: [
          ...dialogue.definitions,
          ...tools.definitions,
          ...interaction.definitions,
          ...(media?.definitions ?? []),
        ],
        nativeFiles: media?.definitions.some(({ name }) => name === "panda_artifacts_import_file")
          ? (read: (filename: string) => Promise<Buffer>) => {
              nativeOutput = read;
            }
          : undefined,
        async started(scope: ApplicationRunScope) {
          execution = await tools.started(scope);
        },
        async call(
          call: ApplicationToolCall,
          ask: (
            scope: ApplicationRunScope,
            values: EngineQuestion[],
          ) => ReturnType<import("../questions/service.js").CreationQuestions["ask"]>,
          saving: () => Promise<void>,
        ) {
          await options.authorize(lease.owner, task.projectId);
          signal.throwIfAborted();
          binding(call);
          if (dialogue.handles(call.name)) {
            await active(call);
            return dialogue.call(
              call.arguments,
              (question) => ask(call, [{ id: randomUUID(), question, isOther: true }]),
              interaction.receipt,
            );
          }
          return creationToolActivity(
            options.progress,
            lease,
            call.name,
            async () => {
              const mediaTool = media?.definitions.some((tool) => tool.name === call.name) ? media : undefined;
              if (call.name === CREATE_DOCUMENT_TOOL || (mediaTool && call.name !== "panda_creation_original_read")) {
                const blocked = dialogue.blockedDelivery();
                if (blocked) return blocked;
              }
              if (mediaTool) {
                if (["panda_artifacts_save", "panda_artifacts_import_file"].includes(call.name)) await saving();
                return mediaTool.call(call);
              }
              if ([DOCUMENT_DESTINATIONS_TOOL, FILE_DIRECTORY_TOOL].includes(call.name)) return tools.call(call);
              if (call.name !== CREATE_DOCUMENT_TOOL) return interaction.call(call);
              await saving();
              return tools.call(call);
            },
            options.now,
            options.diagnostic,
          );
        },
      };
    },
  };
}

export type CreationExecutionTools = ReturnType<typeof createCreationExecutionTools>;
