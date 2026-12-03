import type { HarnessCatalog } from "./contracts.js";

export const runtimeCreationPath = "/api/harness-runtimes/operations/create";

export function isRuntimeCreationOperationId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
}

export function isRuntimeCreationScope(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

export interface RuntimeCreationReceipt {
  operationId: string;
  runtimeId: string;
  revision: number;
}

export interface RuntimeCreationResult {
  receipt: RuntimeCreationReceipt;
  catalog: HarnessCatalog;
}
