import type { IncomingMessage, ServerResponse } from "node:http";
import { isRecord } from "../../shared/records.js";
import { BUILTIN_SKILL_COVERS } from "../../shared/skills/cover-assets.js";
import { CREATION_STYLES, TEMPLATE_PREVIEW_ASSETS } from "../../shared/template-previews/assets.js";
import { INSTALL_ASSETS } from "../../shared/install-assets.js";
import {
  KNOWLEDGE_STYLES,
  CLI_STYLES,
  BOT_STYLES,
  DATABASE_STYLES,
  ORIGINAL_STORAGE_STYLES,
  GADGET_STYLES,
  GADGET_RUNTIME_ASSETS,
} from "../../shared/interface-assets.js";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { SUPPORTED_LOCALES } from "../../shared/i18n/locale-policy.js";
import { resolveSafeRegularFile } from "../security/path-utils.js";
import { matchesRequestOrigin } from "./origin.js";

import { BROWSER_STEERING_RECEIPT } from "../../shared/browser-rpc-compat.js";

const BROWSER_RPC_METHODS = new Set([
  BROWSER_STEERING_RECEIPT,
  "model/list",
  "permissionProfile/list",
  "account/logout",
  "account/rateLimits/read",
  "thread/list",
  "thread/read",
  "thread/delete",
  "thread/name/set",
  "thread/resume",
  "thread/turns/list",
  "thread/goal/set",
  "thread/goal/get",
  "thread/goal/clear",
  "thread/compact/start",
  "thread/fork",
  "review/start",
  "host/thread/live",
  "host/thread/history",
  "thread/start",
  "thread/queue/add",
  "thread/queue/list",
  "thread/queue/delete",
  "turn/start",
  "turn/steer",
  "turn/interrupt",
]);

const PUBLIC_ASSETS = new Set([
  ...Object.values(BUILTIN_SKILL_COVERS),
  ...CREATION_STYLES,
  ...TEMPLATE_PREVIEW_ASSETS,
  ...SUPPORTED_LOCALES.map((locale) => `/locales/${locale.code}.json`),
  "/index.html",
  "/style.css",
  "/workbench.css",
  "/documents.css",
  "/document-authoring.css",
  "/document-workspace.css",
  "/document-code.css",
  "/document-publication.css",
  "/packages.css",
  "/workbench-forms.css",
  ...KNOWLEDGE_STYLES,
  ...CLI_STYLES,
  ...BOT_STYLES,
  ...DATABASE_STYLES,
  ...ORIGINAL_STORAGE_STYLES,
  ...GADGET_STYLES,
  ...GADGET_RUNTIME_ASSETS,
  "/source-import.css",
  "/publishing.css",
  "/builds.css",
  "/delivery.css",
  "/social.css",
  "/session-workspace.css",
  "/message-composer.css",
  "/settings-workspace.css",
  "/workbench-chrome.css",
  "/workbench-layout.css",
  "/creative.css",
  "/appearance.css",
  "/file-preview.css",
  "/favicon.svg",
  "/auth-bootstrap.js",
  "/i18n.js",
  "/http-client.js",
  "/panda-brand.js",
  "/app.bundle.js",
  "/database-maintenance.bundle.js",
  "/file-preview.bundle.js",
  "/terminal-runtime.bundle.js",
  "/bots.bundle.js",
  "/settings-pages.bundle.js",
  "/knowledge.bundle.js",
  "/content-workspace.bundle.js",
  "/workbench-documents.bundle.js",
  "/conversation-math.bundle.js",
  "/creative-assets.bundle.js",
  "/template-details.bundle.js",
  "/template-settings.bundle.js",
  "/writing-skill.bundle.js",
  "/document-creation.bundle.js",
  "/document-code-runtime.bundle.js",
  "/document-rich-runtime.bundle.js",
  "/assets/panda-icon.png",
  "/assets/panda-mark.svg",
  ...INSTALL_ASSETS,
]);

export function safeEqual(left: unknown, right: string) {
  if (typeof left !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

const PASSWORD_SESSION_COOKIE = "panda_force_session";
const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const STORED_PASSWORD_VERSION = 1;

export interface StoredPassword {
  version: 1;
  algorithm: "scrypt";
  salt: string;
  hash: string;
}

function sessionSignature(payload: string, password: string) {
  return createHmac("sha256", password).update(payload).digest("base64url");
}

export function parseCookieHeader(header: unknown) {
  const values: Record<string, string | undefined> = Object.create(null);
  for (const part of String(header || "").split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    if (!name) continue;
    try {
      values[name] = decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      values[name] = part.slice(separator + 1).trim();
    }
  }
  return values;
}

export function passwordSessionToken(request: IncomingMessage): string | null {
  return parseCookieHeader(request.headers.cookie)[PASSWORD_SESSION_COOKIE] || null;
}

export function createPasswordSession(password: string, { now = Date.now(), ttlMs = DEFAULT_SESSION_TTL_MS } = {}) {
  const expiresAt = now + ttlMs;
  const payload = `${expiresAt}.${randomBytes(24).toString("base64url")}`;
  return { token: `${payload}.${sessionSignature(payload, password)}`, expiresAt };
}

export function verifyPasswordSession(token: unknown, password: string | null | undefined, { now = Date.now() } = {}) {
  if (!token || !password) return false;
  const pieces = String(token).split(".");
  if (pieces.length !== 3) return false;
  const [expiresText, nonce, signature] = pieces;
  const expiresAt = Number(expiresText);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= now || !nonce || !signature) return false;
  return safeEqual(signature, sessionSignature(`${expiresText}.${nonce}`, password));
}

export function passwordSessionCookie(
  token: string,
  { secure = false, maxAgeSeconds = Math.floor(DEFAULT_SESSION_TTL_MS / 1000) } = {},
) {
  return `${PASSWORD_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function createStoredPassword(
  password: unknown,
  { salt = randomBytes(16).toString("base64url") } = {},
): StoredPassword {
  if (typeof password !== "string" || !password || typeof salt !== "string" || !salt)
    throw new Error("Password and salt are required");
  const hash = scryptSync(password, salt, 32).toString("base64url");
  return { version: STORED_PASSWORD_VERSION, algorithm: "scrypt", salt, hash };
}

export function isStoredPassword(value: unknown): value is StoredPassword {
  return (
    isRecord(value) &&
    value.version === STORED_PASSWORD_VERSION &&
    value.algorithm === "scrypt" &&
    typeof value.salt === "string" &&
    value.salt.length >= 16 &&
    typeof value.hash === "string" &&
    value.hash.length >= 32
  );
}

export function verifyStoredPassword(password: unknown, credential: unknown) {
  if (typeof password !== "string" || !isStoredPassword(credential)) return false;
  try {
    return safeEqual(scryptSync(password, credential.salt, 32).toString("base64url"), credential.hash);
  } catch {
    return false;
  }
}

export function storedPasswordSessionSecret(credential: unknown) {
  if (!isStoredPassword(credential)) return null;
  return createHash("sha256").update(`panda-force-session:${credential.salt}:${credential.hash}`).digest("base64url");
}

function hostnameOf(hostHeader?: string) {
  if (!hostHeader) return null;
  try {
    return new URL(`http://${hostHeader}`).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return null;
  }
}

function isLoopbackAddress(address?: string) {
  const value = (address || "").replace(/^::ffff:/, "").toLowerCase();
  return value === "127.0.0.1" || value === "::1";
}

function isLoopbackHost(hostHeader?: string) {
  const host = hostnameOf(hostHeader);
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

function suppliedToken(authorization?: string) {
  if (!authorization) return null;
  if (authorization.startsWith("Bearer ")) return authorization.slice(7);
  if (!authorization.startsWith("Basic ")) return null;
  try {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0 || decoded.slice(0, separator) !== "codex") return null;
    return decoded.slice(separator + 1);
  } catch {
    return null;
  }
}

export function isAllowedBrowserRpcMethod(method: unknown) {
  return typeof method === "string" && BROWSER_RPC_METHODS.has(method);
}

interface RequestAuthorization {
  remoteAddress?: string;
  hostHeader?: string;
  authorization?: string;
  accessToken?: string | null;
  cookie?: string | null;
  origin?: string;
  fetchSite?: string | string[];
  forwardedFor?: string | string[] | null;
  forwarded?: string | null;
  realIp?: string | string[] | null;
  allowLoopback?: boolean;
  now?: number;
}

export function isRequestAuthorized({
  remoteAddress,
  hostHeader,
  authorization,
  accessToken,
  cookie = null,
  origin,
  fetchSite,
  forwardedFor = null,
  forwarded = null,
  realIp = null,
  allowLoopback = true,
  now = Date.now(),
}: RequestAuthorization) {
  if (!matchesRequestOrigin({ hostHeader, origin, fetchSite })) return false;
  const proxied = Boolean(forwardedFor || forwarded || realIp);
  if (!accessToken && allowLoopback && !proxied && isLoopbackAddress(remoteAddress) && isLoopbackHost(hostHeader))
    return true;
  if (accessToken) {
    const candidate = suppliedToken(authorization);
    if (candidate != null && safeEqual(candidate, accessToken)) return true;
    return verifyPasswordSession(parseCookieHeader(cookie)[PASSWORD_SESSION_COOKIE], accessToken, { now });
  }
  return false;
}

export { resolveSafeRegularFile } from "../security/path-utils.js";

export function resolvePublicAsset(pathname: string, publicDir: string) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded === "/") decoded = "/index.html";
  if (!PUBLIC_ASSETS.has(decoded)) return null;
  return resolveSafeRegularFile(publicDir, `.${decoded}`);
}

export function unauthorizedResponse(res: ServerResponse) {
  // PandaForce owns sign-in; a Basic challenge would open the browser's native login dialog.
  res.writeHead(401, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify({ error: "Authentication required" }));
}

export function isAuthorizedHttpRequest(
  req: IncomingMessage,
  accessToken: string | null | undefined,
  allowLoopback = true,
  allowCookie = true,
) {
  return isRequestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    hostHeader: req.headers.host,
    authorization: req.headers.authorization,
    cookie: allowCookie ? req.headers.cookie : null,
    accessToken,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
    forwardedFor: req.headers["x-forwarded-for"],
    forwarded: req.headers.forwarded,
    realIp: req.headers["x-real-ip"],
    allowLoopback,
  });
}
