import { randomBytes } from "node:crypto";
import type { CredentialEncryption, SecretEnvelope } from "../../security/crypto/contracts.js";
import type { ProtectionState } from "./state.js";
import { nonce, digest, base32, registration, assertion, verifyCode, validOrigin } from "./factors.js";

export type Body = Record<string, unknown>;
export interface Context {
  session: string;
  origin: string;
  now: number;
  user: string;
  cipher: CredentialEncryption;
}
const binding = (ownerId: string) => ({
  ownerId,
  connectorId: "auth-totp",
  connectionId: "0da8a9dd-2d6d-4335-99d1-1b85ec19acb5",
});
function challenge(s: ProtectionState, c: Context, purpose: string) {
  const entry = { purpose, session: c.session, origin: c.origin, value: nonce(), expires: c.now + 120000 };
  s.challenges = [entry, ...s.challenges.filter((x) => x.expires > c.now)].slice(0, 8);
  return entry.value;
}
function take(s: ProtectionState, c: Context, purpose: string, b: Body) {
  const i = s.challenges.findIndex(
    (x) =>
      x.value === b.challenge &&
      x.expires > c.now &&
      x.origin === c.origin &&
      x.session === c.session &&
      x.purpose === purpose,
  );
  return i < 0 ? undefined : s.challenges.splice(i, 1)[0];
}
export function prompt(s: ProtectionState, c: Context) {
  const pk = s.passkey;
  return {
    totp: !!s.totp,
    ...(pk && pk.origin === c.origin ? { credential: pk.id, challenge: challenge(s, c, "check") } : {}),
  };
}
async function code(c: Context, envelope: SecretEnvelope, value: unknown, last = -1) {
  const { key } = await c.cipher.open(binding(c.user), envelope);
  if (typeof key !== "string") throw Error();
  return verifyCode(Buffer.from(key, "base64"), value, c.now, last);
}
export async function verifyFactor(s: ProtectionState, c: Context, b: Body) {
  if (!s.passkey && !s.totp) return "ok";
  if (!b.proof) return "required";
  if (typeof b.proof === "string") {
    const i = s.codes.indexOf(digest(b.proof.trim()));
    if (i >= 0) {
      s.codes.splice(i, 1);
      s.devices = [];
      s.challenges = [];
      delete s.enrolling;
      return "recovery";
    }
    if (s.totp) {
      const step = await code(c, s.totp, b.proof, s.last);
      if (step !== null) {
        s.last = step;
        return "ok";
      }
    }
  } else {
    const asked = take(s, c, "check", b);
    if (asked && s.passkey && assertion(b.proof, asked, s.passkey)) return "ok";
  }
  return "denied";
}
export async function prepare(s: ProtectionState, c: Context, method: unknown) {
  const codes = Array.from({ length: 8 }, () => randomBytes(12).toString("hex"));
  const pending = { enrollment: nonce(), session: c.session, expires: c.now + 600000, codes: codes.map(digest) };
  if (method === "totp") {
    const key = randomBytes(20);
    s.enrolling = { ...pending, secret: await c.cipher.seal(binding(c.user), { key: key.toString("base64") }) };
    return { enrollment: pending.enrollment, codes, secret: base32(key) };
  }
  if (method === "passkey" && validOrigin(c.origin)) {
    s.enrolling = pending;
    return { enrollment: pending.enrollment, codes, challenge: challenge(s, c, "register"), handle: digest(c.user) };
  }
  return null;
}
export async function finish(s: ProtectionState, c: Context, b: Body) {
  const e = s.enrolling;
  if (!e || e.enrollment !== b.enrollment || e.session !== c.session || e.expires <= c.now) return null;
  if (e.secret) {
    const step = await code(c, e.secret, b.proof);
    if (step === null) return null;
    s.last = step;
    s.totp = e.secret;
  } else if (!e.passkey) {
    const asked = take(s, c, "register", b);
    const key = asked && registration(b.proof, asked);
    if (!key) return null;
    e.passkey = key;
    return { challenge: challenge(s, c, "confirm"), credential: key.id };
  } else {
    const asked = take(s, c, "confirm", b);
    if (!asked || !assertion(b.proof, asked, e.passkey)) return null;
    s.passkey = e.passkey;
  }
  s.codes = e.codes;
  delete s.enrolling;
  return { done: true };
}
