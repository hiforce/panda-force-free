export const networkModes = ["open", "allowlist", "private"] as const;
export type NetworkMode = (typeof networkModes)[number];
export interface AccessRules {
  network: NetworkMode;
  ranges: string[];
  maintenance: boolean;
  invitedOnly: boolean;
}
export const stopScopes = ["global", "user", "bot", "runtime", "account"] as const;
export type StopScope = (typeof stopScopes)[number];
export interface StopTarget {
  scope: StopScope;
  id: string;
}
export interface BillingAssignment {
  source: string;
  account: string;
  limit: "unknown" | "alerts" | "provider";
  reviewedAt: number;
}
export interface SecuritySnapshot {
  revision: number;
  access: AccessRules;
  previous?: AccessRules;
  trialUntil?: number;
  paused: StopTarget[];
  assignments: BillingAssignment[];
  recoveryReady: boolean;
}
export type ControlCommand =
  | { action: "preview" | "trial"; access: AccessRules }
  | { action: "confirm" | "rollback" | "issue" }
  | { action: "pause" | "resume"; target: StopTarget }
  | { action: "assign"; source: string; account: string; limit: BillingAssignment["limit"] };
export interface ConsumptionCapabilities {
  usageReporting: boolean | null;
  requestInterception: boolean | null;
  outputLimit: boolean | null;
  costEstimation: boolean | null;
  cancellation: boolean | null;
  providerHardLimit: boolean | null;
}
export const inventoryKinds = [
  "runtime",
  "connector",
  "storage",
  "bot",
  "media",
  "remote",
  "cli",
  "mail",
  "credential",
  "publication",
] as const;
export type InventoryKind = (typeof inventoryKinds)[number];
export interface InventoryAsset {
  kind: InventoryKind;
  id: string;
  name: string;
  high: boolean;
  source?: string;
  count?: number;
  controls?: ConsumptionCapabilities;
}
export interface SecurityOverview extends SecuritySnapshot {
  spending?: import("./spending.js").SpendOverview;
  assets: InventoryAsset[];
  unavailable: InventoryKind[];
  users: { id: string; name: string }[];
  addressKnown: boolean;
  events: { at: number; action: ControlCommand["action"] | "recover"; target?: StopTarget }[];
}
