export const spendScopes = ["global", "user", "runtime", "model", "account", "bot", "project", "source"] as const;
export const spendMetrics = ["calls", "gateway", "tokens", "cost", "failures", "parallel"] as const;
export const spendPeriods = ["minute", "hour", "day", "month"] as const;
export type SpendMetric = (typeof spendMetrics)[number];
export interface SpendRule {
  locale?: string;
  scope: (typeof spendScopes)[number];
  id: string;
  metric: SpendMetric;
  period: (typeof spendPeriods)[number];
  limit: number;
  enforce: boolean;
  email: boolean;
  currency?: string;
}
export interface SpendTarget {
  owner: string;
  runtimeId?: string;
  source?: string;
  botId?: string;
  projectId?: string;
  model?: string;
  workload?: string;
}
export interface SpendEntry extends SpendTarget {
  id: string;
  at: number;
  accounts: string[];
  channel: "task" | "gateway" | "media" | "native";
  status: "pending" | "uncertain" | "done" | "failed" | "blocked";
  tokens?: number;
  cost?: number;
  currency?: string;
  duration?: number;
}
export interface SpendTotals {
  calls: number;
  gateway: number;
  tokens: number;
  unknown: number;
  failures: number;
  blocked: number;
  duration: number;
}
export interface SpendOverview {
  revision: number;
  rules: Array<SpendRule & { used: number; held: number; unknown: number; overrun?: boolean }>;
  days: Array<SpendTotals & { date: string }>;
  recent: SpendEntry[];
  unresolved: SpendEntry[];
  alerts: SpendAlert[];
}
export interface SpendAlert {
  locale?: string;
  at: number;
  metric: SpendMetric;
  scope: SpendRule["scope"];
  threshold: number;
  overrun?: boolean;
  delivery: "off" | "pending" | "sent" | "failed";
}
export type SpendCommand =
  | { action: "budget"; rule: SpendRule }
  | { action: "removeBudget"; index: number }
  | { action: "reconcile"; id: string; outcome: "failed" | "done"; tokens?: number; cost?: number; currency?: string };
