import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { AccessRules, ControlCommand, SecuritySnapshot, StopTarget } from "../../../shared/security-center.js";
import type { RecordStore, StoredRecord } from "../../storage-records/contracts.js";
import { isRecord } from "../../../shared/records.js";
import { accessRules, commandOf, ControlFailure, targetOf } from "./validation.js";
import { networkAllows } from "./network.js";

const key = "security:installation:v1";
const kind = "security-policy";
const digest = (token: string) => createHash("sha256").update(token).digest("hex");
interface Trial {
  access: AccessRules;
  expires: number;
  session: string;
}
interface State {
  access: AccessRules;
  trial?: Trial;
  recovery?: string;
  paused: StopTarget[];
  assignments: SecuritySnapshot["assignments"];
  events: SecurityEvent[];
}
export interface SecurityEvent {
  at: number;
  actor: string;
  action: ControlCommand["action"] | "recover";
  target?: StopTarget;
}
function decode(row: StoredRecord | null): State {
  if (!row)
    return {
      access: { network: "open", ranges: [], maintenance: false, invitedOnly: false },
      paused: [],
      assignments: [],
      events: [],
    };
  if (row.kind !== kind || row.owner !== "application") throw new ControlFailure("unavailable", 503);
  const data: unknown = JSON.parse(row.data);
  if (!isRecord(data) || !Array.isArray(data.paused) || !Array.isArray(data.assignments) || !Array.isArray(data.events))
    throw new ControlFailure("unavailable", 503);
  const assignments = data.assignments.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.reviewedAt !== "number") throw new ControlFailure("unavailable", 503);
    const { source, account, limit, reviewedAt } = entry;
    const command = commandOf({ action: "assign", source, account, limit });
    if (command.action !== "assign") throw new ControlFailure("unavailable", 503);
    return { source: command.source, account: command.account, limit: command.limit, reviewedAt };
  });
  const state: State = {
    access: accessRules(data.access),
    paused: data.paused.map(targetOf),
    assignments,
    events: data.events,
  };
  if (typeof data.recovery === "string" && /^[a-f0-9]{64}$/.test(data.recovery)) state.recovery = data.recovery;
  if (data.trial !== undefined) {
    if (!isRecord(data.trial) || typeof data.trial.expires !== "number" || typeof data.trial.session !== "string")
      throw new ControlFailure("unavailable", 503);
    state.trial = { access: accessRules(data.trial.access), expires: data.trial.expires, session: data.trial.session };
  }
  return state;
}
function effective(state: State, revision: number, now: number): SecuritySnapshot {
  const trial = state.trial && state.trial.expires > now ? state.trial : undefined;
  return {
    revision,
    access: trial?.access ?? state.access,
    paused: state.paused,
    assignments: state.assignments,
    recoveryReady: !!state.recovery,
    ...(trial ? { previous: state.access, trialUntil: trial.expires } : {}),
  };
}
export function sameTarget(a: StopTarget, b: StopTarget) {
  return a.scope === b.scope && a.id === b.id;
}
function changeStop(state: State, target: StopTarget, stop: boolean) {
  const remaining = state.paused.filter((row) => !sameTarget(row, target));
  if (stop) remaining.push(target);
  if (stop && remaining.length > 2048 && target.scope !== "global") throw new ControlFailure("conflict", 409);
  state.paused = remaining;
}
function assign(state: State, cmd: Extract<ControlCommand, { action: "assign" }>, now: number) {
  const { account, source, limit } = cmd;
  const old = state.assignments.find((a) => a.source === source);
  if (old && state.paused.some((t) => t.scope === "account" && t.id === old.account) && old.account !== account)
    throw new ControlFailure("conflict", 409);
  state.assignments = state.assignments.filter((a) => a.source !== source);
  if (state.assignments.length >= 2048) throw new ControlFailure("conflict", 409);
  state.assignments.push({ account, source, limit, reviewedAt: now });
}
export interface SecurityActor {
  actor: string;
  session: string;
  address: string;
}
function updateAccess(state: State, cmd: ControlCommand, who: SecurityActor, now: number) {
  if (cmd.action === "issue") {
    const code = randomBytes(24).toString("base64url");
    state.recovery = digest(code);
    return code;
  }
  if (cmd.action === "trial") {
    if (!state.recovery) throw new ControlFailure("recovery", 409);
    if (state.trial || !who.session || !networkAllows(cmd.access, who.address))
      throw new ControlFailure("conflict", 409);
    state.trial = { access: cmd.access, expires: now + 300000, session: digest(who.session) };
  } else if (cmd.action === "confirm") {
    if (
      !state.trial ||
      !who.session ||
      state.trial.session === digest(who.session) ||
      !networkAllows(state.trial.access, who.address)
    )
      throw new ControlFailure("conflict", 409);
    state.access = state.trial.access;
    delete state.trial;
  } else if (cmd.action === "rollback") delete state.trial;
  else throw new ControlFailure("invalid", 400);
}
function recover(state: State, code: string) {
  if (!state.recovery || !timingSafeEqual(Buffer.from(digest(code)), Buffer.from(state.recovery)))
    throw new ControlFailure("denied", 403);
  delete state.recovery;
  delete state.trial;
  state.access = { network: "open", ranges: [], maintenance: true, invitedOnly: true };
  changeStop(state, { scope: "global", id: "all" }, true);
}

/** One atomic record on the installation database. No timer or leader is needed to expire a trial. */
export class SecurityPolicy {
  constructor(
    private readonly store: RecordStore,
    private readonly now: () => number = Date.now,
  ) {}
  async snapshot() {
    const row = await this.store.read(key);
    const state = decode(row);
    return { ...effective(state, row?.revision ?? 0, this.now()), events: state.events };
  }
  async change(revision: number, command: ControlCommand, who: SecurityActor) {
    const cmd = commandOf(command);
    if (cmd.action === "preview") return { allowed: networkAllows(cmd.access, who.address) };
    return this.commit(
      revision,
      who.actor,
      cmd.action,
      (state, now) => {
        if (cmd.action === "pause" || cmd.action === "resume") changeStop(state, cmd.target, cmd.action === "pause");
        else if (cmd.action === "assign") assign(state, cmd, now);
        else return updateAccess(state, cmd, who, now);
      },
      "target" in cmd ? cmd.target : undefined,
    );
  }
  /** This port is deliberately not exposed by the browser routes. Recovery never grants a session. */
  offlineRecovery(
    code: string,
    reset?: (tx: import("../../storage-records/contracts.js").RecordTransaction, now: number) => Promise<void>,
  ) {
    return this.commit(null, "operator", "recover", (state) => recover(state, code), undefined, reset);
  }
  private commit(
    revision: number | null,
    actor: string,
    action: SecurityEvent["action"],
    edit: (s: State, n: number) => string | void,
    target?: StopTarget,
    reset?: (tx: import("../../storage-records/contracts.js").RecordTransaction, now: number) => Promise<void>,
  ) {
    return this.store.transaction(async (tx) => {
      const row = await tx.get(key),
        current = row?.revision ?? 0;
      if (revision !== null && current !== revision) throw new ControlFailure("conflict", 409);
      const now = this.now(),
        state = decode(row);
      if (state.trial && state.trial.expires <= now) delete state.trial;
      const recoveryCode = edit(state, now);
      await reset?.(tx, now);
      state.events = [{ at: now, actor, action, target }, ...state.events].slice(0, 100);
      await tx.put(
        { id: key, kind, owner: "application", revision: current + 1, data: JSON.stringify(state), updatedAt: now },
        row?.revision ?? null,
      );
      return { revision: current + 1, ...(recoveryCode ? { recoveryCode } : {}) };
    });
  }
}
