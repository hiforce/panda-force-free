import type { MySQLSession } from "../../database/mysql-session.js";
import { decodeWorkflowStep, type StepRow } from "./workflow-step-read.js";

export { decodeWorkflowStep, type StepRow } from "./workflow-step-read.js";

export async function mysqlReadWorkflowSteps(db: MySQLSession, job: string) {
  return (await db.all<StepRow>("SELECT * FROM panda_force_publication_steps WHERE jobId=? ORDER BY id", [job])).map(
    decodeWorkflowStep,
  );
}
