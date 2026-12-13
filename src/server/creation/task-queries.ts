import {
  CREATION_NOTIFICATION_PAGE_SIZE,
  CREATION_NOTIFICATION_PREVIEW_SIZE,
  creationNotificationCursor,
  type CreationNotificationPosition,
} from "../../shared/creation/notifications.js";
import type { CreationAvailability, CreationTaskView } from "../../shared/creation/contracts.js";
import type { CreationHistory, CreationManagement, CreationOperationScope } from "./ports.js";
import { creationHistoryCommand } from "./history/contracts.js";
import { CreationError } from "./contracts.js";
import { creationId, creationUuid, creationRecord, creationInteger } from "./validation.js";
import type { CreationTaskProjection } from "./task-projection.js";
import type { CreationTaskDetails } from "./task-details.js";

export interface CreationQueryPorts {
  tasks: Pick<CreationManagement, "get" | "notifications" | "readNotification">;
  history: Pick<CreationHistory, "rounds" | "list" | "clearHistory">;
  projection: Pick<CreationTaskProjection, "view" | "identity" | "notification" | "notificationArtifact">;
  details: Pick<CreationTaskDetails, "read">;
  authorize(owner: string, projectId: string): Promise<void>;
  availability(): Promise<CreationAvailability>;
  now(): number;
}

/** Authorized reads and history mutations share the public projection and its visibility checks. */
export class CreationTaskQueries {
  constructor(
    private readonly scope: CreationOperationScope,
    private readonly ports: CreationQueryPorts,
  ) {}
  options() {
    return this.scope.using(this.ports.availability);
  }
  notifications(owner: string, query?: "preview" | { before?: CreationNotificationPosition }) {
    return this.scope.using(async () => {
      const items: import("../../shared/creation/contracts.js").CreationNotification[] = [];
      const append = async (record: import("./ports.js").CreationNotificationRecord) => {
        const projected = await this.ports.projection.notification(owner, record);
        if (projected) items.push(projected);
      };
      if (query && query !== "preview") {
        let before = query.before;
        const limit = CREATION_NOTIFICATION_PAGE_SIZE + 1;
        while (items.length < limit) {
          const records = (await this.ports.tasks.notifications?.(owner, { before, limit })) ?? [];
          for (const record of records) {
            await append(record);
            if (items.length === limit) break;
          }
          if (records.length < limit) break;
          before = records.at(-1);
        }
        const page = items.slice(0, CREATION_NOTIFICATION_PAGE_SIZE);
        return { items: page, nextCursor: items.length === limit ? creationNotificationCursor(page.at(-1)!) : null };
      }
      for (const record of (await this.ports.tasks.notifications?.(owner)) ?? []) {
        // Preview needs the authorized unread total, but no additional read items once the list is full.
        if (query === "preview" && record.readAt !== null && items.length >= CREATION_NOTIFICATION_PREVIEW_SIZE)
          continue;
        await append(record);
      }
      return {
        items: query === "preview" ? items.slice(0, CREATION_NOTIFICATION_PREVIEW_SIZE) : items,
        unreadCount: items.filter((item) => item.readAt === null).length,
      };
    });
  }
  readNotification(owner: string, value: unknown) {
    return this.scope.using(async () => {
      if (!this.ports.tasks.readNotification) throw new CreationError("unavailable");
      const input = creationRecord(value, ["taskId", "generation"]),
        id = creationUuid(input.taskId),
        generation = creationInteger(input.generation);
      const task = await this.ports.tasks.get(owner, id);
      if (!(await this.ports.projection.notificationArtifact(owner, task, "markRead")))
        throw new CreationError("notFound");
      await this.ports.tasks.readNotification(owner, id, generation, this.ports.now());
      return { taskId: id, generation, read: true };
    });
  }
  rounds(owner: string, id: string, cursor?: string) {
    return this.scope.using(
      async (): Promise<import("../../shared/creation/contracts.js").CreationConversationPage> => {
        const task = await this.ports.tasks.get(owner, creationUuid(id));
        await this.ports.authorize(owner, task.spec.projectId);
        if (!this.ports.history.rounds) throw new CreationError("unavailable");
        const page = await this.ports.history.rounds(owner, id, cursor);
        const creation = await this.ports.projection.identity(owner, {
          rootId: page.rootId,
          createdAt: page.createdAt,
          rounds: page.rounds,
        });
        await this.ports.authorize(owner, task.spec.projectId);
        return { creation, latestTaskId: page.latestTaskId, ids: page.ids, nextCursor: page.nextCursor };
      },
    );
  }
  clearHistory(owner: string, value: unknown) {
    return this.scope.using(async () => {
      const command = creationHistoryCommand(value);
      if (!this.ports.history.clearHistory) throw new CreationError("unavailable");
      if (command.taskId) {
        const task = await this.ports.tasks.get(owner, command.taskId);
        await this.ports.authorize(owner, task.spec.projectId);
      }
      return this.ports.history.clearHistory(owner, command, this.ports.now());
    });
  }
  list(owner: string, projectId: string) {
    return this.scope.using(async () => {
      const all = projectId === "*";
      if (!all) {
        creationId(projectId);
        await this.ports.authorize(owner, projectId);
      }
      const tasks = (await this.ports.history.list(owner, all ? undefined : projectId)).slice(0, 50);
      const projections = tasks.map(async (task) => {
        try {
          return await this.ports.projection.view(owner, task);
        } catch (error) {
          if (all && error instanceof CreationError && error.code === "notFound") return null;
          throw error;
        }
      });
      const views = await Promise.all(projections).finally(() => Promise.allSettled(projections));
      return views.filter((task): task is CreationTaskView => task !== null);
    });
  }
  detail(owner: string, id: string, conversation = true, expectedProject?: string) {
    return this.scope.using(() => this.ports.details.read(owner, id, conversation, expectedProject));
  }
}
