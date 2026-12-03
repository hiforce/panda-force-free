import type { Database } from "bun:sqlite";
import type { KnowledgeGenerationPolicyStore } from "../generation/contracts.js";
import type { KnowledgeTaskStore } from "../tasks/contracts.js";
import { cancelGeneratedTasks } from "./generation-common.js";
import { GenerationPolicyWorkflow, type GenerationPolicyRow } from "./generation-policy-workflow.js";

export class KnowledgeGenerationPolicies
  extends GenerationPolicyWorkflow<"sync">
  implements KnowledgeGenerationPolicyStore
{
  constructor(db: Database, tasks: Pick<KnowledgeTaskStore, "cancel">) {
    const policy = db.query<GenerationPolicyRow, [string, string]>(
      "SELECT * FROM knowledge_generation_policies WHERE owner=? AND project=?",
    );
    const next = db.query<GenerationPolicyRow, [number, string, string, string]>(
      `SELECT * FROM knowledge_generation_policies
      WHERE enabled=1 AND nextScanAt<=? AND (owner>? OR (owner=? AND project>?)) ORDER BY owner,project LIMIT 1`,
    );
    const save = db.query(
      `INSERT INTO knowledge_generation_policies(owner,project,revision,enabled,purpose,selection,dailyLimit,pendingLimit,observedCommit,updatedAt)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(owner,project)
        DO UPDATE SET revision=excluded.revision,enabled=excluded.enabled,purpose=excluded.purpose,selection=excluded.selection,
        dailyLimit=excluded.dailyLimit,pendingLimit=excluded.pendingLimit,observedCommit=excluded.observedCommit,updatedAt=excluded.updatedAt,nextScanAt=0,scanFailures=0`,
    );
    const clearJobs = db.query("DELETE FROM knowledge_generation_jobs WHERE owner=? AND project=?");
    const insertJob = db.query(
      `INSERT INTO knowledge_generation_jobs(owner,project,documentId,version,policyRevision,operationId,state,token,leaseUntil,notBefore,failures,taskId,updatedAt,sourceKind) VALUES(?,?,?,?,?,?,?,NULL,NULL,?,0,NULL,?,?)`,
    );
    const setAdmission = db.query(
      "UPDATE knowledge_generation_policies SET nextAdmissionAt=? WHERE owner=? AND project=?",
    );
    const failures = db.query<{ scanFailures: number }, [string, string]>(
      "SELECT scanFailures FROM knowledge_generation_policies WHERE owner=? AND project=?",
    );
    const recordCheck = db.query(
      `UPDATE knowledge_generation_policies SET nextScanAt=?,scanFailures=CASE WHEN ?=1 THEN MIN(scanFailures+1,8) ELSE 0 END
      ,nextAdmissionAt=CASE WHEN ?=1 AND nextAdmissionAt IS NOT NULL THEN MAX(nextAdmissionAt,?) ELSE nextAdmissionAt END
      WHERE owner=? AND project=? AND revision=? AND observedCommit IS ?`,
    );
    super(
      "sync",
      {
        policy: (owner, project) => policy.get(owner, project),
        next: (now, afterOwner, afterProject) => next.get(now, afterOwner, afterOwner, afterProject),
        cancel: (owner, project, now) => cancelGeneratedTasks(db, tasks, owner, project, now),
        save: (values) => save.run(...values),
        clearJobs: (owner, project) => clearJobs.run(owner, project),
        insertJob: (values) => insertJob.run(...values),
        setAdmission: (owner, project, deadline) => setAdmission.run(deadline, owner, project),
        failures: (current) => failures.get(current.owner, current.project)?.scanFailures ?? 0,
        recordCheck: (current, deadline, failed) =>
          recordCheck.run(
            deadline,
            failed,
            failed,
            deadline,
            current.owner,
            current.project,
            current.revision,
            current.observedCommit,
          ),
      },
      {
        reads: { transaction: (work) => work() },
        writes: { transaction: (work) => db.transaction(work).immediate() },
      },
    );
  }
}
