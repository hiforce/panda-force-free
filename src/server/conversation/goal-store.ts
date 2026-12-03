import type { Goal } from "../../shared/engine/types.js";
import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

interface GoalRow {
  thread_id: unknown;
  goal_id: unknown;
  status: unknown;
  objective: unknown;
  token_budget: unknown;
  tokens_used: unknown;
  time_used_seconds: unknown;
  created_at_ms: unknown;
  updated_at_ms: unknown;
}

function storedInteger(value: unknown) {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function normalizeRow(row: GoalRow): Goal {
  const tokenBudget = storedInteger(row.token_budget) ?? null;
  const tokensUsed = storedInteger(row.tokens_used) ?? 0;
  const timeUsedSeconds = storedInteger(row.time_used_seconds) ?? 0;
  const updatedAtMs = storedInteger(row.updated_at_ms) ?? 0;
  return {
    threadId: String(row.thread_id),
    goalId: String(row.goal_id),
    status: String(row.status),
    objective: String(row.objective || ""),
    tokenBudget,
    tokensUsed,
    timeUsedSeconds,
    createdAtMs: storedInteger(row.created_at_ms) ?? 0,
    updatedAtMs,
    updatedAt: updatedAtMs,
    progress:
      tokenBudget && tokenBudget > 0
        ? { completed: tokensUsed, total: tokenBudget, kind: "tokens" }
        : { elapsedSeconds: timeUsedSeconds, kind: "time" },
  };
}

function sameGoal(left: Goal | null, right: Goal | null) {
  return JSON.stringify(left) === JSON.stringify(right);
}

interface GoalStoreOptions {
  path?: string;
  home?: string;
  onChange?: (current: Goal | null, previous: Goal | null) => void;
  intervalMs?: number;
}

export class GoalStore {
  #path;
  #onChange;
  #intervalMs;
  #db: Database | null = null;
  #timer: ReturnType<typeof setInterval> | null = null;
  #goals = new Map<string, Goal>();

  constructor({
    path,
    home = process.env.HOME || process.cwd(),
    onChange = () => {},
    intervalMs = 1000,
  }: GoalStoreOptions = {}) {
    this.#path = resolve(path || join(process.env.CODEX_HOME || join(home, ".codex"), "goals_1.sqlite"));
    this.#onChange = onChange;
    this.#intervalMs = intervalMs;
  }

  #open() {
    if (this.#db || !existsSync(this.#path)) return this.#db;
    try {
      this.#db = new Database(this.#path, { readonly: true, create: false });
      return this.#db;
    } catch {
      this.#db = null;
      return null;
    }
  }

  refresh() {
    const db = this.#open();
    if (!db) return;
    let rows: GoalRow[];
    try {
      rows = db
        .query<GoalRow, []>(
          "SELECT thread_id, goal_id, objective, status, token_budget, tokens_used, time_used_seconds, created_at_ms, updated_at_ms FROM thread_goals",
        )
        .all();
    } catch {
      return;
    }
    const next = new Map(
      rows.map((row) => {
        const goal = normalizeRow(row);
        return [goal.threadId, goal];
      }),
    );
    const ids = new Set([...this.#goals.keys(), ...next.keys()]);
    for (const threadId of ids) {
      const previous = this.#goals.get(threadId) || null;
      const current = next.get(threadId) || null;
      if (!sameGoal(previous, current)) this.#onChange(current, previous);
    }
    this.#goals = next;
  }

  get(threadId: string) {
    return this.#goals.get(threadId) || null;
  }

  emit(threadId: string) {
    const goal = this.get(threadId);
    if (goal) this.#onChange(goal, null);
  }

  start() {
    if (this.#timer) return;
    this.refresh();
    this.#timer = setInterval(() => this.refresh(), this.#intervalMs);
  }

  stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    this.#db?.close();
    this.#db = null;
  }
}

export function goalNotification(goal: Goal | null) {
  if (!goal) return null;
  return {
    method: "goal/status/changed",
    params: goal,
  };
}
