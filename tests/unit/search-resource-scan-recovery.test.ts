import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSearchDatabase } from "../../src/server/search/storage/database.js";
import { SearchResourceScans } from "../../src/server/search/storage/resource-scans.js";

const storage = "a".repeat(64),
  name = "b".repeat(64),
  other = "c".repeat(64),
  end = { physical: null, allocations: null },
  initial = { physical: "", allocations: "" };

test("damaged derived scan fields restart a fenced cycle and preserve primary records, ownership and receipts", () => {
  const damaged: [string, string | number][] = [
    ["cursor", "{"],
    ["summary", '{"checked":-1}'],
    ["previous", "unreadable"],
    ["state", "invented"],
    ["token", "not-a-token"],
    ["epoch", 0],
    ["epoch", Number.MAX_SAFE_INTEGER],
    ["leaseUntil", -1],
    ["nextAt", "invalid"],
    ["batches", -1],
    ["startedAt", -1],
    ["checkedAt", -1],
    ["completedAt", -1],
    ["attempts", 99],
    ["failure", "unknown"],
    ["summary", "x".repeat(1025)],
  ];
  for (const [column, value] of damaged) {
    const db = openSearchDatabase(":memory:"),
      scans = new SearchResourceScans(db, () => 1000000),
      operation = randomUUID();
    try {
      db.query("INSERT INTO search_resources VALUES(?,?,?,?,NULL,'building',NULL,NULL,0,NULL,1,1)").run(
        storage,
        name,
        "recipe",
        "marker",
      );
      db.query("INSERT INTO search_meta VALUES('unverified-index-references','damaged-but-protective')").run();
      const binding = db.query("SELECT * FROM search_binding").all(),
        sources = db.query("SELECT * FROM search_sources").all(),
        allocations = db.query("SELECT * FROM search_resources").all();
      scans.request(storage, operation);
      const stale = scans.claim(storage, false)!;
      db.query("UPDATE search_resource_scans SET " + column + "=? WHERE storage=?").run(value, storage);
      expect(scans.view(storage, false).state).toBe("queued");
      expect(scans.heartbeat(stale)).toBeFalse();
      expect(scans.finish(stale, end, [])).toBeFalse();
      scans.fail(stale, "forbidden");
      const recovered = scans.claim(storage, false)!;
      expect(recovered.token).not.toBe(stale.token);
      expect(recovered.cursor).toEqual(initial);
      expect(scans.finish(recovered, end, [{ name, status: "unowned", missing: false }])).toBeTrue();
      scans.request(storage, operation);
      expect(scans.view(storage, false).state).toBe("ready");
      expect(db.query("SELECT * FROM search_binding").all()).toEqual(binding);
      expect(db.query("SELECT * FROM search_sources").all()).toEqual(sources);
      expect(db.query("SELECT * FROM search_resources").all()).toEqual(allocations);
      expect(db.query("SELECT value FROM search_meta WHERE id='unverified-index-references'").get()).toEqual({
        value: "damaged-but-protective",
      });
      expect(db.query("SELECT count(*) n FROM search_resource_requests").get()).toEqual({ n: 1 });
    } finally {
      db.close();
    }
  }
});

test("repaired scan and valid previous report survive reopening without rewriting unchanged metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "panda-scan-repair-")),
    path = join(root, "search.sqlite");
  let db = openSearchDatabase(path),
    scans = new SearchResourceScans(db, () => 1000000);
  try {
    scans.request(storage, randomUUID(), "rotated");
    scans.finish(scans.claim(storage, false)!, end, [{ name, status: "protected", missing: false }]);
    scans.request(storage, randomUUID(), "rotated");
    const previous = scans.view(storage, false).previous;
    db.query("UPDATE search_resource_scans SET cursor='invalid' WHERE storage=?").run(storage);
    const checkpoint = db.query("SELECT * FROM search_resource_scans WHERE storage=?").get(storage);
    db.exec(`CREATE TRIGGER fail_scan_recovery BEFORE INSERT ON search_meta
      WHEN NEW.id LIKE 'resource-scan-recovery:%'
      BEGIN SELECT RAISE(ABORT, 'recovery-marker-unavailable'); END`);
    expect(() => scans.view(storage, false)).toThrow("recovery-marker-unavailable");
    expect(db.query("SELECT * FROM search_resource_scans WHERE storage=?").get(storage)).toEqual(checkpoint);
    db.exec("DROP TRIGGER fail_scan_recovery");
    expect(scans.view(storage, false).previous).toEqual(previous);
    expect(scans.connection(storage)).toBe("rotated");
    const before = db.query("SELECT total_changes() n").get();
    for (let i = 0; i < 10; i++) expect(scans.view(storage, false).state).toBe("queued");
    expect(db.query("SELECT total_changes() n").get()).toEqual(before);
    db.close();
    db = openSearchDatabase(path);
    scans = new SearchResourceScans(db, () => 1000000);
    expect(scans.view(storage, false).previous).toEqual(previous);
    expect(scans.connection(storage)).toBe("rotated");
    expect(scans.claim(storage, false)?.cursor).toEqual(initial);
  } finally {
    db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("invalid observations discard the whole derived batch and fence its token before any new observation writes", () => {
  const db = openSearchDatabase(":memory:"),
    scans = new SearchResourceScans(db);
  try {
    scans.request(storage, randomUUID());
    scans.finish(scans.claim(storage, false)!, { physical: name, allocations: name }, [
      { name, status: "protected", missing: false },
    ]);
    const stale = scans.claim(storage, false)!;
    db.query("UPDATE search_resource_observations SET missing=2 WHERE storage=? AND epoch=?").run(storage, stale.epoch);
    expect(
      scans.finish(stale, end, [
        { name: other, status: "retained", missing: false },
        { name, status: "removed", missing: false },
      ]),
    ).toBeFalse();
    expect(db.query("SELECT name FROM search_resource_observations ORDER BY name").all()).toEqual([{ name }]);
    expect(scans.heartbeat(stale)).toBeFalse();
    expect(scans.claim(storage, false)?.cursor).toEqual(initial);
    expect(db.query("SELECT count(*) n FROM search_meta WHERE id LIKE 'resource-scan-recovery:%'").get()).toEqual({
      n: 1,
    });
  } finally {
    db.close();
  }
});

test("checkpoint and pruning failures roll back the entire batch before a retry", () => {
  const db = openSearchDatabase(":memory:"),
    scans = new SearchResourceScans(db, () => 1000000);
  try {
    scans.request(storage, randomUUID());
    db.query("UPDATE search_resource_scans SET epoch=3 WHERE storage=?").run(storage);
    db.query("INSERT INTO search_resource_observations VALUES(?,1,?,'unowned',0,1)").run(storage, other);
    const ticket = scans.claim(storage, false)!;
    const saved = () => db.query("SELECT name,epoch FROM search_resource_observations ORDER BY epoch").all();
    const batch = [{ name, status: "protected" as const, missing: false }];
    db.exec(`CREATE TRIGGER fail_scan_checkpoint BEFORE UPDATE OF batches ON search_resource_scans
      WHEN NEW.batches>OLD.batches
      BEGIN SELECT RAISE(ABORT, 'scan-checkpoint-unavailable'); END`);
    expect(() => scans.finish(ticket, end, batch)).toThrow("scan-checkpoint-unavailable");
    expect(scans.heartbeat(ticket)).toBeTrue();
    expect(saved()).toEqual([{ name: other, epoch: 1 }]);
    db.exec("DROP TRIGGER fail_scan_checkpoint");
    db.exec(`CREATE TRIGGER fail_scan_prune BEFORE DELETE ON search_resource_observations
      BEGIN SELECT RAISE(ABORT, 'scan-prune-unavailable'); END`);
    expect(() => scans.finish(ticket, end, batch)).toThrow("scan-prune-unavailable");
    expect(scans.heartbeat(ticket)).toBeTrue();
    expect(saved()).toEqual([{ name: other, epoch: 1 }]);
    db.exec("DROP TRIGGER fail_scan_prune");
    expect(scans.finish(ticket, end, batch)).toBeTrue();
    expect(scans.finish(ticket, end, batch)).toBeFalse();
    expect(saved()).toEqual([{ name, epoch: 3 }]);
    expect(scans.view(storage, false)).toMatchObject({ state: "ready", batches: 1, summary: { protected: 1 } });
  } finally {
    db.close();
  }
});

test("rollover at the largest valid epoch carries the new lease and connection selection", () => {
  const db = openSearchDatabase(":memory:"),
    scans = new SearchResourceScans(db, () => 1000000),
    largest = Number.MAX_SAFE_INTEGER - 1;
  try {
    scans.request(storage, randomUUID());
    db.query("UPDATE search_resource_scans SET epoch=? WHERE storage=?").run(largest, storage);
    const first = scans.claim(storage, false)!;
    expect(first.epoch).toBe(largest);
    expect(scans.finish(first, end, [])).toBeTrue();

    const request = randomUUID();
    scans.request(storage, request, "configured-profile");
    const rollover = scans.claim(storage, false)!;
    expect(rollover.epoch).toBeLessThan(largest);
    expect(scans.connection(storage)).toBe("configured-profile");
    expect(db.query("SELECT epoch FROM search_resource_requests WHERE operation=?").get(request)).toEqual({
      epoch: rollover.epoch,
    });

    db.query("UPDATE search_resource_scans SET epoch=?,cursor='invalid' WHERE storage=?").run(largest, storage);
    expect(scans.view(storage, false).state).toBe("queued");
    expect(scans.heartbeat(rollover)).toBeFalse();
    const repaired = scans.claim(storage, false)!;
    expect(repaired.epoch).toBeLessThan(largest);
    expect(repaired.cursor).toEqual(initial);
  } finally {
    db.close();
  }
});

test("repair leaves an unreadable explicit connection visible until an administrator selects a profile", () => {
  const db = openSearchDatabase(":memory:"),
    scans = new SearchResourceScans(db, () => 1000000);
  try {
    scans.request(storage, randomUUID(), "configured-profile");
    const key = "resource-scan-connection:" + storage;
    const value = '{"unreadable":true}';
    db.query("UPDATE search_meta SET value=? WHERE id=?").run(value, key);
    expect(() => scans.connection(storage)).toThrow("configuration");
    db.query("UPDATE search_resource_scans SET cursor='invalid' WHERE storage=?").run(storage);
    expect(scans.view(storage, false).state).toBe("queued");
    expect(() => scans.connection(storage)).toThrow("configuration");
    expect(db.query("SELECT value FROM search_meta WHERE id=?").get(key)).toEqual({ value });

    scans.request(storage, randomUUID(), "rotated-profile");
    expect(scans.connection(storage)).toBe("rotated-profile");
  } finally {
    db.close();
  }
});
