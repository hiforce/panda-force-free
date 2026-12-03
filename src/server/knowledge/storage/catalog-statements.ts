/** Both drivers use the same receipt and ownership restrictions. Table names are fixed by the adapter. */
export function knowledgeCatalogStatements(driver: "sqlite" | "mysql") {
  const prefix = driver === "mysql" ? "panda_force_" : "";
  const selection = `SELECT t.id taskId,t.owner,t.project,t.outputDigest,t.inputDigest,t.result,c.outputDigest storedOutput,c.projection,c.digest FROM ${prefix}knowledge_tasks t LEFT JOIN ${prefix}knowledge_catalog c ON c.taskId=t.id `;
  const scoped = "t.state='completed' AND t.project=? AND (?!='personal' OR t.owner=?)";
  return {
    lookup: selection + "WHERE t.id=? AND " + scoped,
    lookupBatch(count: number) {
      return selection + `WHERE t.id IN (${Array<string>(count).fill("?").join(",")}) AND ` + scoped;
    },
    page: selection + "WHERE " + scoped + " AND t.id>? ORDER BY t.id LIMIT ?",
    candidates(onlyMissing: boolean) {
      const missing = onlyMissing ? "AND (c.taskId IS NULL OR c.outputDigest!=t.outputDigest) " : "";
      return selection + "WHERE t.state='completed' AND t.id>? " + missing + "ORDER BY t.id LIMIT 16";
    },
    current:
      selection +
      "WHERE t.state='completed' AND t.id=? AND t.owner=? AND t.project=? AND t.outputDigest=? AND t.inputDigest=?",
  };
}
