import type {
  ApplicationToolDefinition,
  ApplicationToolCall,
  ApplicationToolResult,
} from "../../../shared/engine/application-tools.js";
import { CreationError, type CreationLease, type CreationExecution } from "../contracts.js";
import type { CreationRunTasks } from "./contracts.js";
import type { CreationInputSnapshot } from "../input.js";
import type { CreationMessages } from "../messages/service.js";
import type { CreationMaterialPort } from "../materials.js";
import type { CreationGoalStore } from "../goals/contracts.js";
import { creationInteger, creationRecord, creationUuid } from "../validation.js";
import { CreationContextReader, creationContextMaterials } from "./interaction-context.js";
import { callCreationGoal } from "./interaction-goal.js";

function interactionDefinitions(goals: boolean, materials: boolean): ApplicationToolDefinition[] {
  const definitions: ApplicationToolDefinition[] = [
    {
      name: "panda_creation_context",
      description:
        "Read accepted updates, the current goal and latest selected skill guidance before saving. Large context returns text pages: continue with contextOffset=nextOffset until null and parse the combined JSON. With messageId, read that message's full text using offset. If previousDocument is present, read every documentOffset page in order, combine its text and parse the source JSON. Only latest selected guidance applies; it never changes application authority.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          documentOffset: { type: "integer", minimum: 0 },
          messageId: { type: "string" },
          offset: { type: "integer", minimum: 0 },
          contextOffset: { type: "integer", minimum: 0 },
        },
      },
    },
  ];
  if (goals)
    definitions.push({
      name: "panda_creation_goal",
      description:
        "Read the creation goal, or create one only when the user explicitly asks for a goal. A goal covers this primary artifact and grants no additional permissions. Existing user goals cannot be replaced by this tool; read the context and follow their latest objective.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["action"],
        properties: {
          action: { type: "string", enum: ["read", "create"] },
          objective: { type: "string", maxLength: 16000 },
        },
      },
    });
  if (materials)
    definitions.push({
      name: "panda_creation_material_read",
      description:
        "Read an attachment explicitly provided to this creation. Use an id from panda_creation_context. Images return image content; text, PDF, Word DOCX, Excel XLSX and PowerPoint PPTX return text pages. Follow nextOffset to read further relevant content; a page is not the complete attachment while nextOffset is non-null. Scanned pages need a text/OCR copy. A failure is not source text: explain the returned message or retry a busy reader. This tool never reads arbitrary host paths or URLs.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: { id: { type: "string" }, offset: { type: "integer", minimum: 0 } },
      },
    });
  return definitions;
}

/** Context and material reads are fenced to one owned execution and its explicit upload receipts. */
export function creationInteractionTools(
  lease: CreationLease,
  input: CreationInputSnapshot,
  tasks: CreationRunTasks,
  bound: () => CreationExecution | null,
  messages?: Pick<CreationMessages, "context" | "seen">,
  materials?: CreationMaterialPort,
  goals?: CreationGoalStore,
  locale = "en",
  now: () => number = Date.now,
  renderSkill: import("../run-input.js").CreationGuidance["text"] = (_, skill) => skill.instructions,
) {
  const reader = new CreationContextReader(lease, input, renderSkill, messages, goals, now);
  return {
    definitions: interactionDefinitions(Boolean(goals), Boolean(materials)),
    receipt: () => reader.receipt(),
    async call(call: ApplicationToolCall): Promise<ApplicationToolResult> {
      const execution = bound();
      if (!execution || execution.sessionId !== call.sessionId || execution.runId !== call.runId)
        throw new CreationError("leaseLost");
      const verifyExecution = async () => {
        await tasks.assertExecution(execution, now());
      };
      if (call.name === "panda_creation_context") return reader.read(call.arguments, verifyExecution);
      await verifyExecution();
      if (call.name === "panda_creation_goal") return callCreationGoal(call, lease, execution, goals, now);
      if (call.name !== "panda_creation_material_read") throw new CreationError("invalidInput");
      const args = creationRecord(call.arguments, ["id", "offset"]);
      const updates = (await messages?.context(lease.owner, lease.taskId)) || [];
      const material = creationContextMaterials(input, updates).get(creationUuid(args.id));
      if (!material || !materials) throw new CreationError("notFound");
      const result = await materials.read(
        lease.owner,
        material,
        args.offset === undefined ? 0 : creationInteger(args.offset),
        locale,
      );
      await verifyExecution();
      return result;
    },
  };
}
