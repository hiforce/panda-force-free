import type { BotRepository } from "../repository.js";
import type { BotWorkspaceRecord, BotWorkspaceKind } from "../workspace/storage.js";
import { botIntegrationCheck as check, type BotIntegrationRecord } from "./configuration.js";
import type { BotIntegrationRunRecord } from "./run-records.js";
import type { BotIntegrationDelivery, BotChannelRecord } from "./delivery-records.js";

export class IntegrationRetention {
  private lastCleanup = 0;
  private retentionCursor = new Map<string, string>();
  async sweep(
    now: number,
    storage: BotRepository["workspace"],
    cancelRun: (row: BotWorkspaceRecord<BotIntegrationRunRecord>) => Promise<void>,
  ) {
    if (now - this.lastCleanup <= 60000) return;
    this.lastCleanup = now;

    for (const kind of [
      "channel-message",
      "run",
      "delivery",
      "task-link",
      "source-item",
      "control",
    ] as BotWorkspaceKind[]) {
      for (const row of await storage.scan(kind, { expiresBefore: now, limit: 80 })) {
        if (kind === "delivery" && row.state === "dispatching") continue;
        if (kind === "run" && ["queued", "collecting", "processing", "review"].includes(row.state)) {
          await cancelRun(row as BotWorkspaceRecord<BotIntegrationRunRecord>);
          continue;
        }
        await storage.batch(row.owner, { checks: [check(row)], removes: [{ kind, id: row.id }] });
      }
    }
    // Shorter retention takes effect for retained payloads. Expiry is never extended by a later edit.
    for (const kind of ["channel-message", "run", "delivery", "task-link"] as const) {
      const page = await storage.scan<BotChannelRecord | BotIntegrationRunRecord | BotIntegrationDelivery>(kind, {
        limit: 80,
        after: this.retentionCursor.get(kind),
      });
      if (page.length === 80) this.retentionCursor.set(kind, page.at(-1)!.id);
      else this.retentionCursor.delete(kind);
      for (const row of page) {
        const integrationId =
          "integrationId" in row.data
            ? row.data.integrationId
            : "view" in row.data
              ? row.data.view.integrationId
              : undefined;
        if (!integrationId) continue;
        const config = await storage.get<BotIntegrationRecord>(row.owner, { kind: "integration", id: integrationId });
        const createdAt =
          "createdAt" in row.data
            ? row.data.createdAt
            : "view" in row.data
              ? row.data.view.createdAt
              : Number(row.id.split(":")[1]);
        const expiresAt = createdAt + (config?.data.config.retentionDays ?? 30) * 86400000;
        if (row.expiresAt !== null && Number.isSafeInteger(expiresAt) && expiresAt < row.expiresAt)
          await storage.batch(row.owner, { checks: [check(row)], puts: [{ ...row, expiresAt }] });
      }
    }
  }
}
