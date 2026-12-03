function sampleQueries(dialect: "sqlite" | "mysql") {
  const sqlite = dialect === "sqlite";
  const table = sqlite ? "native_sample_runs" : "panda_force_native_sample_runs";
  const sequence = sqlite ? "rowid" : "sequence";
  const select = `SELECT * FROM ${table}`;
  const update = `UPDATE ${table}`;
  return {
    row: `${select} WHERE id=?`,
    capacity: `SELECT count(*) AS total,COALESCE(sum(removed=0),0) AS visible,COALESCE(sum(terminal=0),0) AS active,COALESCE(sum(reservedBytes),0) AS used,COALESCE(sum(CASE WHEN owner=? THEN reservedBytes ELSE 0 END),0) AS owned FROM ${table}`,
    reserve: sqlite
      ? `INSERT INTO ${table}(id,owner,signature,sampleKey,record,reservedBytes) VALUES(?,?,?,?,?,?)`
      : `INSERT INTO ${table}(id,owner,signature,sampleKey,record,reservedBytes,logs) VALUES(?,?,?,?,?,?,'')`,
    accept: `${update} SET inputReady=1,reservedBytes=?,record=?,terminal=? WHERE id=?`,
    active: `${select} WHERE inputReady=1 AND terminal=0 ORDER BY ${sequence}`,
    artifacts: `${select} WHERE terminal=1 AND removed=0 ORDER BY ${sequence} DESC`,
    pending: `${select} WHERE inputReady=0 AND terminal=0 ORDER BY ${sequence} LIMIT 16`,
    cleanup: `${select} WHERE terminal=1 AND reservedBytes>0 ORDER BY ${sequence} LIMIT 16`,
    released: `${update} SET reservedBytes=0 WHERE id=? AND terminal=1`,
    latest: `${select} WHERE owner=? AND sampleKey=? AND removed=0 ORDER BY ${sequence} DESC LIMIT 1`,
    list: `${select} WHERE owner=? AND removed=0 ORDER BY ${sequence} DESC LIMIT 100`,
    update: `${update} SET record=?,terminal=? WHERE id=?`,
    logs: `SELECT logs FROM ${table} WHERE id=?`,
    saveLogs: `${update} SET logs=? WHERE id=?`,
    archive: `${update} SET removed=1 WHERE id=?`,
  };
}

export const sqliteSampleQueries = sampleQueries("sqlite");
export const mysqlSampleQueries = sampleQueries("mysql");
