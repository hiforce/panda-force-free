export function generationQueueStatements(dialect: "mysql" | "sqlite") {
  const mysql = dialect === "mysql";
  const jobs = mysql ? "panda_force_knowledge_generation_jobs" : "knowledge_generation_jobs";
  const policies = mysql ? "panda_force_knowledge_generation_policies" : "knowledge_generation_policies";
  const incoming = (column: string) => (mysql ? `VALUES(${column})` : `excluded.${column}`);
  const upsert = mysql ? "ON DUPLICATE KEY UPDATE" : "ON CONFLICT(owner,project,documentId) DO UPDATE SET";
  const location = "owner=? AND project=? AND documentId=?";
  const candidate = `SELECT * FROM ${jobs} WHERE owner=? AND project=? AND policyRevision=?`;
  return {
    policyCurrent: `SELECT 1 FROM ${policies} WHERE owner=? AND project=? AND enabled=1 AND revision=? AND observedCommit ${mysql ? "<=>" : "IS"} ?`,
    jobs: `SELECT documentId,version,state,sourceKind FROM ${jobs} WHERE owner=? AND project=?`,
    replace: `INSERT INTO ${jobs}(owner,project,documentId,version,policyRevision,operationId,state,token,leaseUntil,notBefore,failures,taskId,updatedAt,sourceKind)
      VALUES(?,?,?,?,?,?,'queued',NULL,NULL,?,0,NULL,?,?)
      ${upsert} version=${incoming("version")},sourceKind=${incoming("sourceKind")},policyRevision=${incoming("policyRevision")},
      operationId=${incoming("operationId")},state='queued',token=NULL,leaseUntil=NULL,notBefore=${incoming("notBefore")},
      failures=0,taskId=NULL,updatedAt=${incoming("updatedAt")}`,
    remove: `DELETE FROM ${jobs} WHERE ${location}`,
    commitSnapshot: `UPDATE ${policies} SET observedCommit=? WHERE owner=? AND project=? AND revision=?`,
    duePolicy: `SELECT owner,project,revision,purpose FROM ${policies} WHERE enabled=1 AND scanFailures=0 AND nextAdmissionAt<=?
      ORDER BY nextAdmissionAt,owner,project LIMIT 1`,
    expired: `${candidate} AND state='claimed' AND leaseUntil<=? AND failures<? ORDER BY leaseUntil,updatedAt,documentId LIMIT 1`,
    ready: `${candidate} AND state='queued' AND notBefore<=? AND failures<? ORDER BY notBefore,updatedAt,documentId LIMIT 1`,
    claim: `UPDATE ${jobs} SET state=?,token=?,leaseUntil=?,failures=?,updatedAt=? WHERE ${location}`,
    heartbeat: `UPDATE ${jobs} SET leaseUntil=? WHERE ${location} AND token=?`,
    release: `UPDATE ${jobs} SET state=CASE WHEN failures+?>=? THEN 'failed' ELSE 'queued' END,
      failures=failures+?,token=NULL,leaseUntil=NULL,notBefore=?,updatedAt=? WHERE ${location} AND token=?`,
  };
}
