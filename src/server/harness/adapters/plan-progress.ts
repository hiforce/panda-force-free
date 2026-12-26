import { randomUUID } from "node:crypto";
import { recordOrEmpty as record, textOrEmpty as text } from "../../../shared/records.js";
import type { HarnessPlanStep } from "../../../shared/harness/contracts.js";
import type { HarnessAgentEvent } from "../ports.js";

// Plan snapshots are public timeline data. Never retain tool arguments or provider envelopes.
export class PlanProgress {
  private last = "";

  reset() {
    this.last = "";
  }

  read(entries: unknown): HarnessAgentEvent | undefined {
    if (!Array.isArray(entries)) return;
    const steps: HarnessPlanStep[] = [];
    for (const raw of entries.slice(0, 64)) {
      const row = record(raw);
      const step = (text(row.step) || text(row.title) || text(row.content)).trim().slice(0, 320);
      if (!step) continue;
      const state = row.status;
      const status =
        state === "done" || state === "completed"
          ? "completed"
          : state === "in_progress" || state === "inProgress"
            ? "inProgress"
            : "pending";
      steps.push({ step, status });
    }
    const key = JSON.stringify(steps);
    if (!steps.length || key === this.last) return;
    this.last = key;
    return { type: "progress", id: randomUUID(), status: "complete", activity: { kind: "plan", steps } };
  }
}
