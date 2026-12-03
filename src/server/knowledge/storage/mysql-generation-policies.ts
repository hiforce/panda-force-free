import type { StorageTransaction } from "../../../shared/storage/session.js";
import type { AsyncMetadataStore } from "../metadata-ports.js";
import type { KnowledgeTaskStore } from "../tasks/contracts.js";
import { GenerationPolicyWorkflow, type GenerationPolicyRow } from "./generation-policy-workflow.js";
import type { MySQLMetadataContext } from "./mysql-context.js";
import { mysqlCancelGeneratedTasks } from "./mysql-generation-common.js";

export class MySQLKnowledgeGenerationPolicies extends GenerationPolicyWorkflow<"async"> {
  constructor(db: MySQLMetadataContext, tasks: Pick<AsyncMetadataStore<KnowledgeTaskStore>, "cancel">) {
    const transactions: StorageTransaction<"async"> = { transaction: (work) => db.atomic(async () => work()) };
    super(
      "async",
      {
        policy: (owner, project) =>
          db.one<GenerationPolicyRow>(
            "SELECT * FROM panda_force_knowledge_generation_policies WHERE owner=? AND project=?",
            [owner, project],
          ),
        next: (now, afterOwner, afterProject) =>
          db.one<GenerationPolicyRow>(
            `SELECT * FROM panda_force_knowledge_generation_policies
            WHERE enabled=1 AND nextScanAt<=? AND (owner>? OR (owner=? AND project>?)) ORDER BY owner,project LIMIT 1`,
            [now, afterOwner, afterOwner, afterProject],
          ),
        cancel: (owner, project, now) => mysqlCancelGeneratedTasks(db, tasks, owner, project, now),
        save: (values) =>
          db.execute(
            `INSERT INTO panda_force_knowledge_generation_policies(owner,project,revision,enabled,purpose,selection,dailyLimit,pendingLimit,observedCommit,updatedAt)
            VALUES(?,?,?,?,?,?,?,?,?,?) ON DUPLICATE KEY UPDATE revision=VALUES(revision),enabled=VALUES(enabled),purpose=VALUES(purpose),selection=VALUES(selection),
            dailyLimit=VALUES(dailyLimit),pendingLimit=VALUES(pendingLimit),observedCommit=VALUES(observedCommit),updatedAt=VALUES(updatedAt),nextScanAt=0,scanFailures=0`,
            values,
          ),
        clearJobs: (owner, project) =>
          db.execute("DELETE FROM panda_force_knowledge_generation_jobs WHERE owner=? AND project=?", [owner, project]),
        insertJob: (values) =>
          db.execute(
            `INSERT INTO panda_force_knowledge_generation_jobs(owner,project,documentId,version,policyRevision,operationId,state,token,leaseUntil,notBefore,failures,taskId,updatedAt,sourceKind) VALUES(?,?,?,?,?,?,?,NULL,NULL,?,0,NULL,?,?)`,
            values,
          ),
        setAdmission: (owner, project, deadline) =>
          db.execute(
            "UPDATE panda_force_knowledge_generation_policies SET nextAdmissionAt=? WHERE owner=? AND project=?",
            [deadline, owner, project],
          ),
        failures: async (current) =>
          (
            await db.one<{ scanFailures: number }>(
              "SELECT scanFailures FROM panda_force_knowledge_generation_policies WHERE owner=? AND project=?",
              [current.owner, current.project],
            )
          )?.scanFailures ?? 0,
        recordCheck: (current, deadline, failed) =>
          db.execute(
            `UPDATE panda_force_knowledge_generation_policies SET nextScanAt=?,scanFailures=CASE WHEN ?=1 THEN LEAST(scanFailures+1,8) ELSE 0 END
            ,nextAdmissionAt=CASE WHEN ?=1 AND nextAdmissionAt IS NOT NULL THEN GREATEST(nextAdmissionAt,?) ELSE nextAdmissionAt END
            WHERE owner=? AND project=? AND revision=? AND observedCommit <=> ?`,
            [
              deadline,
              failed,
              failed,
              deadline,
              current.owner,
              current.project,
              current.revision,
              current.observedCommit,
            ],
          ),
      },
      { reads: transactions, writes: transactions },
    );
  }
}
