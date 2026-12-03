import type { DatabaseMigrationPlan, DatabaseOperation, DatabaseOverview } from "../../shared/database/contracts.js";
import { databaseRequest, DatabaseRequestError } from "./api.js";
import {
  clearDatabaseRecovery,
  readDatabaseRecovery,
  rememberDatabaseRecovery,
  type DatabaseRecovery,
} from "./recovery.js";

export type DatabaseOperationAction = "retry" | "cancel";

export interface DatabaseRequestScope {
  signal: AbortSignal;
  current(): boolean;
}

const definitiveStartRejections = new Set([
  "migrationPlanExpired",
  "migrationTargetChanged",
  "administratorRequired",
  "invalidDatabaseConfiguration",
  "incompleteDatabaseBackend",
  "migrationTargetAlreadyOwned",
  "botDatabaseTargetMismatch",
  "migrationAlreadyRunning",
]);

export function databaseOperationPending(operation: DatabaseOperation | null) {
  return operation?.status === "running" || operation?.status === "waiting-restart";
}

function isFinished(operation: DatabaseOperation) {
  return operation.status === "complete" || operation.status === "canceled";
}

function operationPath(id: string) {
  return "/operations/" + encodeURIComponent(id);
}

type ObservedOperation = { kind: "observed"; operation: DatabaseOperation };
type UnknownOperation = { kind: "unknown" };
type StatusResult =
  ObservedOperation | UnknownOperation | { kind: "denied"; error: DatabaseRequestError } | { kind: "missing" };

type StartResult =
  | { kind: "accepted" | "unknown" | "storage-unavailable" }
  | { kind: "recovered"; overview: DatabaseOverview }
  | { kind: "rejected"; overview: DatabaseOverview; error: DatabaseRequestError };

/** Owns the durable receipt and the state used to admit or recover a migration command. */
export class DatabaseMigrationOperation {
  private operation: DatabaseOperation | null = null;
  private receipt: DatabaseRecovery | null = null;
  private actionUncertain = false;
  private dismissed = "";

  get status() {
    return this.operation;
  }

  get hasReceipt() {
    return this.receipt !== null;
  }

  get ownsOperation() {
    return this.operation !== null && this.receipt?.id === this.operation.id;
  }

  get active() {
    return this.operation ? !isFinished(this.operation) : this.hasReceipt;
  }

  get canControl() {
    return !this.actionUncertain && this.ownsOperation;
  }

  mount() {
    this.receipt = readDatabaseRecovery();
    this.actionUncertain = this.hasReceipt;
  }

  mergeOverview(overview: DatabaseOverview) {
    const candidate = overview.operation?.id === this.dismissed ? null : overview.operation;
    this.operation = candidate ?? this.operation;
    this.receipt = readDatabaseRecovery();
    if (candidate && !isFinished(candidate) && candidate.status !== "failed" && !this.ownsOperation) {
      this.receipt = null;
    }
  }

  dismiss() {
    this.dismissed = this.operation?.id ?? "";
    this.operation = null;
    this.receipt = null;
    clearDatabaseRecovery();
  }

  canStart(overview: DatabaseOverview | null, plan: DatabaseMigrationPlan | null): plan is DatabaseMigrationPlan {
    return Boolean(
      overview?.administrator &&
      overview.readiness.ready &&
      plan?.ready &&
      plan.expiresAt > Date.now() &&
      !(this.hasReceipt && this.active),
    );
  }

  canUpdate(action: DatabaseOperationAction) {
    return this.canControl && (action === "retry" ? this.operation?.canRetry : this.operation?.canCancel);
  }

  async recover(scope: DatabaseRequestScope): Promise<StatusResult | undefined> {
    const receipt = this.receipt;
    if (!receipt || !scope.current()) return;
    try {
      const result = await databaseRequest<DatabaseOperation>(
        operationPath(receipt.id),
        "GET",
        undefined,
        scope.signal,
        receipt.statusToken,
      );
      if (!scope.current()) return;
      this.operation = result;
      this.actionUncertain = false;
      return { kind: "observed", operation: result };
    } catch (error) {
      if (!scope.current()) return;
      if (error instanceof DatabaseRequestError) {
        if (error.status === 401 || error.status === 403) {
          this.actionUncertain = true;
          return { kind: "denied", error };
        }
        if (error.code === "operationNotFound") return { kind: "missing" };
      }
      return { kind: "unknown" };
    }
  }

  async start(planId: string, scope: DatabaseRequestScope, onPrepared: () => void): Promise<StartResult | undefined> {
    if (!scope.current()) return;
    let receipt;
    try {
      receipt = rememberDatabaseRecovery();
    } catch {
      return { kind: "storage-unavailable" };
    }
    this.receipt = receipt;
    this.operation = null;
    onPrepared();
    try {
      const result = await databaseRequest<DatabaseOperation>(
        "/migrate",
        "POST",
        { planId, requestId: receipt.id, statusToken: receipt.statusToken },
        scope.signal,
      );
      if (!scope.current()) return;
      this.operation = result;
      return { kind: "accepted" };
    } catch (error) {
      if (!scope.current()) return;
      if (
        error instanceof DatabaseRequestError &&
        error.status >= 400 &&
        error.status < 500 &&
        definitiveStartRejections.has(error.code)
      ) {
        return await this.reconcileRejection(receipt.id, scope, error);
      }
      return { kind: "unknown" };
    }
  }

  private async reconcileRejection(
    id: string,
    scope: DatabaseRequestScope,
    error: DatabaseRequestError,
  ): Promise<StartResult | undefined> {
    try {
      const fresh = await databaseRequest<DatabaseOverview>("", "GET", undefined, scope.signal);
      if (!scope.current()) return;
      this.operation = fresh.operation ?? null;
      if (fresh.operation?.id === id) return { kind: "recovered", overview: fresh };
      clearDatabaseRecovery();
      this.receipt = null;
      return { kind: "rejected", overview: fresh, error };
    } catch {
      if (scope.current()) return { kind: "unknown" };
    }
  }

  async update(
    action: DatabaseOperationAction,
    scope: DatabaseRequestScope,
  ): Promise<ObservedOperation | UnknownOperation | undefined> {
    const receipt = this.receipt;
    if (!receipt || !scope.current() || !this.canUpdate(action)) return;
    this.actionUncertain = true;
    try {
      const result = await databaseRequest<DatabaseOperation>(
        operationPath(receipt.id) + "/" + action,
        "POST",
        {},
        scope.signal,
        receipt.statusToken,
      );
      if (!scope.current()) return;
      this.operation = result;
      this.actionUncertain = false;
      return { kind: "observed", operation: result };
    } catch {
      if (scope.current()) return { kind: "unknown" };
    }
  }
}
