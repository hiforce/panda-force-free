import type { IncomingMessage } from "node:http";
import type { RecordStore, RecordTransaction } from "../../storage-records/contracts.js";
import type { CredentialEncryption } from "../../security/crypto/contracts.js";
import { parseCookieHeader } from "../security.js";
import { reserveAttempt, clearAttempt, type Attempt } from "./attempts.js";
import { digest } from "./factors.js";
import { decode, save, current, view, profileKey, type ProtectionState, type Reason, type Device } from "./state.js";
import { prepare, finish, prompt, verifyFactor, type Context, type Body } from "./verification.js";

export interface Options {
  store: RecordStore;
  address: (req: IncomingMessage) => string;
  region: (address: string) => string;
  cipher: CredentialEncryption;
  initialize: () => Promise<void>;
  alert: (user: string, reason: Reason, address: string, req: IncomingMessage) => Promise<void>;
  now?: () => number;
}
export function deviceCookie(req: IncomingMessage) {
  const id = parseCookieHeader(req.headers.cookie).pf_device;
  return id && /^[\w-]{43}$/.test(id) ? digest(id) : "";
}
const accepted = { status: 200, data: { ok: true } },
  denied = { status: 403, data: { error: "auth.verificationFailed" } };
const limited = { status: 429, data: { error: "auth.tooManyAttempts" } };
function device(req: IncomingMessage, c: Context, options: Options, token: string): Device {
  const address = options.address(req);
  return {
    id: digest(token),
    browser: deviceCookie(req),
    address,
    region: options.region(address),
    agent: (req.headers["user-agent"] ?? "").slice(0, 160),
    created: c.now,
    seen: c.now,
    verified: c.now,
    expires: Number(token.split(".")[0]),
  };
}
// Only the signed-in session and its independent browser cookie establish continuity.
// Network labels and user-agent changes can narrow that grant, never create it.
function browserReason(d: Device, req: IncomingMessage, options: Options) {
  const cookie = deviceCookie(req);
  if (!cookie) return "missing";
  if (cookie !== d.browser) return "device";
  const agent = (req.headers["user-agent"] ?? "").slice(0, 160);
  const family = (value: string) => value.replace(/\d+(?:[._]\d+)*/g, "#");
  if (family(agent) !== family(d.agent)) return "browser";
  if (options.region(options.address(req)) !== d.region) return "region";
  return null;
}
function anomaly(s: ProtectionState, d: Device): Reason | undefined {
  const fingerprint = digest(JSON.stringify([d.browser || d.address, d.agent]));
  const known = s.known ?? [];
  s.known = [{ fingerprint, region: d.region }, ...known.filter((x) => x.fingerprint !== fingerprint)].slice(0, 20);
  if (!known.length) return;
  if (d.region && !known.some((x) => x.region === d.region)) return "region";
  if (!known.some((x) => x.fingerprint === fingerprint)) return "device";
}
function updateFactors(s: ProtectionState, d: Device, now: number) {
  s.devices = [d];
  s.closed = true;
  d.verified = now;
  s.challenges = [];
  delete s.enrolling;
}
type Result = { status: number; data: object };
export class LoginProtection {
  private readonly now;
  constructor(private readonly options: Options) {
    this.now = options.now ?? Date.now;
  }
  attempt(req: IncomingMessage, name: string, scope = "login") {
    return reserveAttempt(
      this.options.store,
      name.toLowerCase(),
      this.options.address(req) || req.socket.remoteAddress || "unknown",
      deviceCookie(req),
      this.now(),
      scope,
    );
  }
  private async change<T>(
    user: string,
    req: IncomingMessage,
    session: string,
    edit: (s: ProtectionState, c: Context, tx: RecordTransaction) => Promise<{ result: T; reason?: Reason }>,
  ) {
    const address = this.options.address(req);
    const { result, notify } = await this.options.store.transaction(async (tx) => {
      const row = await tx.get(profileKey(user)),
        s = decode(row),
        now = this.now();
      const { result, reason } = await edit(
        s,
        { session, origin: req.headers.origin ?? "", now, user, cipher: this.options.cipher },
        tx,
      );
      const notify = reason && !s.events.some((e) => e.reason === reason && now - e.at < 300000) ? reason : undefined;
      if (reason) s.events = [{ reason, at: now, address }, ...s.events.slice(0, 19)];
      await save(tx, user, row, s, now);
      return { result, notify };
    });
    if (notify)
      void this.options
        .alert(user, notify, address, req)
        .catch(() => console.warn("[auth] Alert delivery unavailable"));
    return result;
  }
  async failed(req: IncomingMessage, user: string) {
    await this.change(user, req, "", async () => ({ result: false, reason: "failures" }));
  }
  async login(req: IncomingMessage, user: string, token: string, b: Body, a: Attempt) {
    return this.change<Result>(user, req, "login:" + deviceCookie(req), async (s, c, tx) => {
      const status = await verifyFactor(s, c, b);
      if (status === "required") return { result: { status: 428, data: prompt(s, c) } };
      if (status === "denied") return { result: denied, reason: a.count === 5 ? "failures" : undefined };
      const d = device(req, c, this.options, token),
        reason = status === "recovery" ? "recovery" : anomaly(s, d);
      s.devices = [d, ...s.devices.filter((x) => x.expires > c.now).slice(0, 31)];
      if (s.devices.length === 32) s.closed = true;
      await clearAttempt(tx, a);
      return { result: accepted, reason };
    });
  }
  async check(user: string, token: string, req?: IncomingMessage) {
    const state = decode(await this.options.store.read(profileKey(user))),
      now = this.now();
    const d = current(state, token, now);
    if (!d && state.closed) return false;
    if (!req || (d && now - d.seen < 60000)) return true;
    return this.change(user, req, digest(token), async (s, c) => {
      const item = current(s, token, c.now);
      if (item) item.seen = c.now;
      else if (s.closed) return { result: false };
      else {
        const old = device(req, c, this.options, token);
        old.verified = 0;
        old.created = old.expires - 604800000;
        s.devices = [old, ...s.devices.filter((x) => x.expires > c.now).slice(0, 31)];
        if (s.devices.length === 32) s.closed = true;
      }
      return { result: true };
    });
  }
  async recent(user: string, token: string, conversation?: IncomingMessage) {
    return (await this.verificationReason(user, token, conversation)) === null;
  }
  async verificationReason(user: string, token: string, conversation?: IncomingMessage) {
    const now = this.now(),
      d = current(decode(await this.options.store.read(profileKey(user))), token, now);
    if (!d || !d.verified || d.verified > now) return "legacy";
    if (conversation && d.browser) return browserReason(d, conversation, this.options);
    if (now - d.verified < 300000) return null;
    if (!conversation) return "sensitive";
    return deviceCookie(conversation) ? "legacy" : "missing";
  }
  async summary(user: string, token: string) {
    return view(decode(await this.options.store.read(profileKey(user))), token, this.now());
  }
  async manage(req: IncomingMessage, user: string, token: string, b: Body, password: () => Promise<boolean>) {
    let a: Attempt | null = null;
    if (b.action === "verify" || b.action === "finish") {
      a = await this.attempt(req, "proof:" + user);
      if (!a) return limited;
      if (b.action === "verify" && !(await password())) {
        if (a.count === 5) await this.failed(req, user);
        return denied;
      }
    }
    if (b.action === "prepare" && b.method === "totp") await this.options.initialize();
    return this.change<Result>(user, req, digest(token), async (s, c, tx) => {
      const d = current(s, token, c.now);
      if (!d) return { result: denied };
      if (b.action === "verify" && a) {
        const result = await verifyFactor(s, c, b);
        if (result === "required") return { result: { status: 428, data: prompt(s, c) } };
        if (result === "denied") return { result: denied, reason: a.count === 5 ? "failures" : undefined };
        if (result === "recovery") updateFactors(s, d, c.now);
        // Refresh the device binding only after successful password and factor verification.
        const verified = device(req, c, this.options, token);
        Object.assign(d, verified, { created: d.created });
        await clearAttempt(tx, a);
        return { result: accepted, reason: result === "recovery" ? "recovery" : undefined };
      }
      if (!d.verified || c.now - d.verified >= 300000) return { result: { status: 428, data: { stepUp: true } } };
      if (b.action === "prepare") {
        const data = await prepare(s, c, b.method);
        return { result: data ? { status: 200, data } : denied };
      }
      if (b.action === "finish" && a) {
        const data = await finish(s, c, b);
        if (!data) return { result: denied };
        if (data.done) updateFactors(s, d, c.now);
        await clearAttempt(tx, a);
        return { result: { status: 200, data }, reason: data.done ? "changed" : undefined };
      }
      return modify(s, d, b, c);
    });
  }
  async logout(req: IncomingMessage, user: string, token: string) {
    await this.change(user, req, digest(token), async (s) => {
      s.devices = s.devices.filter((x) => x.id !== digest(token));
      return { result: true };
    });
  }
}
function modify(s: ProtectionState, d: Device, b: Body, c: Context): { result: Result; reason?: Reason } {
  if (b.action === "disable") {
    delete s.passkey;
    delete s.totp;
    delete s.last;
    s.codes = [];
    updateFactors(s, d, c.now);
    return { result: accepted, reason: "changed" };
  }
  if (b.action === "revoke" && b.id !== d.id && s.devices.some((x) => x.id === b.id)) {
    s.devices = s.devices.filter((x) => x.id !== b.id);
    s.closed = true;
    return { result: accepted };
  }
  return { result: denied };
}
