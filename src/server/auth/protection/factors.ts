import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";
import { isRecord } from "../../../shared/records.js";
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const nonce = () => randomBytes(32).toString("base64url");
export function base32(bytes: Buffer) {
  let bits = 0,
    number = 0,
    result = "";
  for (const byte of bytes) {
    number = (number << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[(number >>> bits) & 31];
    }
  }
  if (bits) result += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[(number << (5 - bits)) & 31];
  return result;
}
export function timeCode(key: Buffer, step: number) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const hash = createHmac("sha1", key).update(counter).digest();
  return String((hash.readUInt32BE(hash[19]! & 15) & 0x7fffffff) % 1000000).padStart(6, "0");
}
export function verifyCode(key: Buffer, value: unknown, now: number, last: number) {
  if (typeof value !== "string" || !/^\d{6}$/.test(value)) return null;
  const step = Math.floor(now / 30000);
  for (const n of [step, step - 1, step + 1])
    if (n > last && timingSafeEqual(Buffer.from(timeCode(key, n)), Buffer.from(value))) return n;
  return null;
}
export interface Passkey {
  id: string;
  spki: string;
  origin: string;
  counter: number;
}
export interface Challenge {
  value: string;
  expires: number;
  session: string;
  origin: string;
  purpose: string;
}
export function validOrigin(origin: string) {
  try {
    const u = new URL(origin);
    return u.origin === origin && (u.protocol === "https:" || u.hostname === "localhost");
  } catch {
    return false;
  }
}
function bytes(value: unknown) {
  if (typeof value !== "string" || !/^[-_a-zA-Z0-9]+$/.test(value)) throw Error();
  const b = Buffer.from(value, "base64url");
  if (b.toString("base64url") !== value) throw Error();
  return b;
}
function client(value: unknown, challenge: Challenge, type: string) {
  const raw = bytes(value),
    json: unknown = JSON.parse(raw.toString());
  if (
    !isRecord(json) ||
    json.type !== type ||
    json.origin !== challenge.origin ||
    json.challenge !== challenge.value ||
    json.crossOrigin ||
    json.topOrigin !== undefined
  )
    throw Error();
  return createHash("sha256").update(raw).digest();
}
function authenticator(value: unknown, origin: string) {
  const data = bytes(value),
    flags = data[32]!;
  if (
    data.length < 37 ||
    data.subarray(0, 32).toString("hex") !== digest(new URL(origin).hostname) ||
    (flags & 5) !== 5 ||
    (flags & 16 && !(flags & 8))
  )
    throw Error();
  return data;
}
/** Only ES256, no attestation trust. Enrollment also requires a fresh signed assertion with the proposed key. */
export function registration(value: unknown, challenge: Challenge): Passkey | null {
  try {
    if (!isRecord(value) || typeof value.id !== "string" || typeof value.spki !== "string") return null;
    client(value.client, challenge, "webauthn.create");
    const auth = authenticator(value.auth, challenge.origin),
      id = bytes(value.id);
    if (
      !(auth[32]! & 64) ||
      id.length > 1023 ||
      auth.readUInt16BE(53) !== id.length ||
      !auth.subarray(55, 55 + id.length).equals(id)
    )
      return null;
    const key = createPublicKey({ key: bytes(value.spki), format: "der", type: "spki" });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") return null;
    return { id: value.id, spki: value.spki, counter: auth.readUInt32BE(33), origin: challenge.origin };
  } catch {
    return null;
  }
}
export function assertion(value: unknown, challenge: Challenge, key: Passkey) {
  try {
    if (!isRecord(value) || value.id !== key.id || challenge.origin !== key.origin) return false;
    const hash = client(value.client, challenge, "webauthn.get"),
      auth = authenticator(value.auth, key.origin);
    const counter = auth.readUInt32BE(33);
    if ((counter || key.counter) && counter <= key.counter) return false;
    if (
      !verify(
        "sha256",
        Buffer.concat([auth, hash]),
        { key: bytes(key.spki), format: "der", type: "spki" },
        bytes(value.signature),
      )
    )
      return false;
    key.counter = counter;
    return true;
  } catch {
    return false;
  }
}
