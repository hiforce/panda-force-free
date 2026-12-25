import { CreationError, creationCanContinueFailedTask } from "./contracts.js";
import type { CreationHistory, CreationManagement, CreationOperationScope, CreationResult } from "./ports.js";
import { creationGoalCommand, creationGoalView } from "./goals/contracts.js";
import { creationUuid } from "./validation.js";
import type { CreationSubmissions } from "./submissions.js";
import type { CreationTaskProjection } from "./task-projection.js";
import type { CreationQuestions } from "./questions/service.js";
import type { CreationMessages } from "./messages/service.js";
import type { CreationGoalStore } from "./goals/contracts.js";

export interface CreationCommandPorts {
  tasks: Pick<CreationManagement, "get" | "cancel">;
  history: Pick<CreationHistory, "retry">;
  submissions: CreationSubmissions;
  projection: Pick<CreationTaskProjection, "view">;
  questions: CreationQuestions;
  authorize(owner: string, projectId: string): Promise<void>;
  runtime: { wake(): CreationResult<void>; interrupt(owner: string, id: string): void };
  now(): number;
  messages?: CreationMessages;
  goals?: CreationGoalStore;
}

/** Mutations share one task admission boundary and wake or interrupt only the owning runtime. */
export class CreationTaskCommands {
  constructor(
    private readonly scope: CreationOperationScope,
    private readonly ports: CreationCommandPorts,
  ) {}

  private async authorized(owner: string, id: string, expectedProject?: string) {
    const task = await this.ports.tasks.get(owner, creationUuid(id));
    if (expectedProject !== undefined && task.spec.projectId !== expectedProject) throw new CreationError("notFound");
    await this.ports.authorize(owner, task.spec.projectId);
    return task;
  }
  submit(owner: string, value: unknown) {
    return this.scope.using(async () => {
      const task = await this.ports.submissions.submit(owner, value);
      this.ports.runtime.wake();
      return this.ports.projection.view(owner, task);
    });
  }
  goal(owner: string, id: string, value: unknown) {
    const command = creationGoalCommand(structuredClone(value));
    return this.scope.using(async () => {
      if (!this.ports.goals) throw new CreationError("unavailable");
      const original = await this.authorized(owner, id);
      let task = original;
      if (["set", "create"].includes(command.action) && original.artifact && original.state === "succeeded") {
        await this.ports.goals.check(owner, command.id, command);
        const last = (await this.ports.messages?.public(owner, id))?.at(-1);
        task = await this.ports.submissions.followUp(owner, id, {
          id: command.id,
          prompt: command.objective,
          ...(command.runtimeId === undefined ? {} : { runtimeId: command.runtimeId }),
          ...(command.model === undefined ? {} : { model: command.model }),
          ...(command.effort === undefined ? {} : { effort: command.effort }),
          ...(last ? { selections: last.selections } : {}),
        });
      }
      const event = await this.ports.goals.command(owner, task.spec.id, command, this.ports.now());
      if (command.action === "pause") this.ports.runtime.interrupt(owner, task.spec.id);
      else this.ports.runtime.wake();
      await this.ports.authorize(owner, task.spec.projectId);
      const projected = await this.ports.projection.view(owner, await this.ports.tasks.get(owner, task.spec.id));
      return { task: projected, goal: creationGoalView(event, projected) };
    });
  }
  followUp(owner: string, id: string, value: unknown, expectedProject?: string) {
    return this.scope.using(async () => {
      const task = await this.ports.submissions.followUp(owner, creationUuid(id), value, expectedProject);
      this.ports.runtime.wake();
      return this.ports.projection.view(owner, task);
    });
  }
  message(owner: string, id: string, value: unknown) {
    const frozen = structuredClone(value);
    return this.scope.using(async () => {
      const task = await this.authorized(owner, id);
      if (this.ports.messages && (await this.ports.messages.submit(owner, id, frozen, true)))
        return this.ports.projection.view(owner, task);
      if (
        !(frozen && typeof frozen === "object" && Object.hasOwn(frozen, "updateGeneration")) &&
        ((task.artifact && task.state === "succeeded") ||
          task.state === "replied" ||
          creationCanContinueFailedTask(task))
      ) {
        const next = await this.ports.submissions.followUp(owner, id, frozen);
        this.ports.runtime.wake();
        return this.ports.projection.view(owner, next);
      }
      if (!this.ports.messages) throw new CreationError("unavailable");
      await this.ports.messages.submit(owner, id, frozen);
      return this.ports.projection.view(owner, await this.ports.tasks.get(owner, id));
    });
  }
  cancel(owner: string, id: string, expectedProject?: string) {
    return this.scope.using(async () => {
      await this.authorized(owner, id, expectedProject);
      const cancelled = await this.ports.tasks.cancel(owner, id, this.ports.now());
      this.ports.runtime.interrupt(owner, id);
      return this.ports.projection.view(owner, cancelled);
    });
  }
  retry(owner: string, id: string, operationId: string, expectedProject?: string) {
    return this.scope.using(async () => {
      const task = await this.authorized(owner, id, expectedProject);
      if (
        !task.artifact &&
        (task.failure === "imageCapacity" ||
          (task.failure === "targetChanged" && (task.spec.target.document || task.spec.previousTaskId)))
      ) {
        const recovered = await this.ports.submissions.recover(owner, id, operationId, expectedProject);
        const goal = await this.ports.goals?.read(owner, id);
        if (goal?.goal)
          await this.ports.goals!.command(
            owner,
            recovered.spec.id,
            { id: operationId, action: "set", objective: goal.goal.objective },
            this.ports.now(),
          );
        this.ports.runtime.wake();
        return this.ports.projection.view(owner, recovered);
      }
      const goal = await this.ports.goals?.read(owner, id);
      if (goal?.goal)
        await this.ports.goals!.command(owner, id, { id: operationId, action: "resume" }, this.ports.now());
      const retried = goal?.goal
        ? await this.ports.tasks.get(owner, id)
        : await this.ports.history.retry(owner, id, operationId, this.ports.now());
      this.ports.runtime.wake();
      return this.ports.projection.view(owner, retried);
    });
  }
  answer(owner: string, id: string, value: unknown, expected?: { taskId: string; project: string }) {
    return this.scope.using(async () => {
      const result = await this.ports.questions.answer(owner, creationUuid(id), value, expected);
      this.ports.runtime.wake();
      return this.ports.projection.view(owner, await this.ports.tasks.get(owner, result.taskId));
    });
  }
}
