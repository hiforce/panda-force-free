import { createHash } from "node:crypto";
import type { CreationGoal } from "../../../shared/creation/contracts.js";
import type { ApplicationToolCall, ApplicationToolResult } from "../../../shared/engine/application-tools.js";
import { stableJson } from "../../../shared/stable-json.js";
import { CreationError, type CreationExecution, type CreationLease } from "../contracts.js";
import type { CreationGoalStore } from "../goals/contracts.js";
import { creationGoalObjective, creationRecord, creationUuidFromDigest } from "../validation.js";

export async function callCreationGoal(
  call: ApplicationToolCall,
  lease: CreationLease,
  execution: CreationExecution,
  goals: CreationGoalStore | undefined,
  now: () => number,
): Promise<ApplicationToolResult> {
  if (!goals) throw new CreationError("unavailable");
  const args = creationRecord(call.arguments, ["action", "objective"]);
  if (args.action === "read") {
    if (args.objective !== undefined) throw new CreationError("invalidInput");
    const goal = (await goals.read(lease.owner, lease.taskId))?.goal || null;
    return goalResult(goal);
  }
  if (args.action !== "create") throw new CreationError("invalidInput");
  const objective = creationGoalObjective(args.objective),
    id = creationUuidFromDigest(
      createHash("sha256")
        .update(
          stableJson({
            purpose: "creation-goal-call",
            taskId: lease.taskId,
            generation: lease.generation,
            callId: call.callId,
            objective,
          }),
        )
        .digest("hex"),
    );
  try {
    const event = await goals.command(lease.owner, lease.taskId, { id, action: "create", objective }, now(), execution);
    return goalResult(event.goal);
  } catch (error) {
    if (error instanceof CreationError && error.code === "conflict")
      return {
        success: false,
        text: stableJson({
          error: "goalAlreadyExists",
          action: "Read panda_creation_context and use the current goal. Only the user can replace it.",
        }),
      };
    throw error;
  }
}

function goalResult(goal: CreationGoal | null): ApplicationToolResult {
  const result = {
    goal,
    instruction:
      "Read panda_creation_context before saving so the complete current goal is included in the saved result.",
  };
  const text = stableJson(result);
  return {
    success: true,
    text: text.length <= 24000 ? text : stableJson({ goalId: goal?.id, instruction: result.instruction }),
  };
}
