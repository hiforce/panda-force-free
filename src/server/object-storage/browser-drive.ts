import { createHash } from "node:crypto";
import type { StorageBrowserEntry } from "../../shared/workspace-tools/storage-browser.js";
import { OAuthHttp } from "../security/oauth/http.js";
import { OAuthError } from "../security/oauth/errors.js";
import { discardResponse, requestWithAbort } from "../security/response-lifetime.js";
import { StorageBrowseError } from "./browser-errors.js";

const driveApi = "https://www.googleapis.com/drive/v3/files",
  folderMime = "application/vnd.google-apps.folder";
const idPattern = /^[A-Za-z0-9_-]{1,256}$/;
const accessTokenPattern = /^[\x21-\x7e]{1,8192}$/;

export interface DriveCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
}

export interface DriveBrowserOptions {
  signal?: AbortSignal;
  tokens?: DriveTokenManager;
}

interface CachedDriveToken {
  accessToken: string;
  expiresAt: number;
}

interface InflightDriveRefresh {
  controller: AbortController;
  subscribers: number;
  promise: Promise<string>;
}

function safeGoogleUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 4096) return;
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      ["docs.google.com", "drive.google.com"].includes(url.host)
    )
      return url.href;
  } catch {
    return;
  }
}

function assertNotAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw new OAuthError("authorizationUnavailable");
}

function mergeSignals(first?: AbortSignal, second?: AbortSignal): AbortSignal | undefined {
  if (first && second && first !== second) return AbortSignal.any([first, second]);
  return first ?? second;
}

function parseDriveCredentials(secret: Record<string, unknown>): DriveCredentials {
  const { clientId, clientSecret, refreshToken } = secret;
  if (typeof clientId !== "string" || typeof clientSecret !== "string" || typeof refreshToken !== "string")
    throw new StorageBrowseError("unavailable", 503);
  return { clientId, clientSecret, refreshToken };
}

function driveCredentialKey(credentials: DriveCredentials) {
  return createHash("sha256")
    .update(JSON.stringify([credentials.clientId, credentials.clientSecret, credentials.refreshToken]))
    .digest("hex");
}

async function refreshDriveAccessToken(
  credentials: DriveCredentials,
  send: typeof fetch,
  signal?: AbortSignal,
): Promise<{ accessToken: string; expiresIn?: number }> {
  assertNotAborted(signal);
  const http = new OAuthHttp(send, 15000, 1024 * 1024);
  let token: Record<string, unknown>;
  try {
    token = await http.request("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: credentials.clientId,
        client_secret: credentials.clientSecret,
        refresh_token: credentials.refreshToken,
        grant_type: "refresh_token",
      }),
      signal,
    });
  } catch (error) {
    if (error instanceof OAuthError && error.code === "authorizationRejected")
      throw new StorageBrowseError("driveAuthorization", 403);
    throw error;
  }
  if (typeof token.access_token !== "string" || !accessTokenPattern.test(token.access_token))
    throw new StorageBrowseError("unavailable", 503);
  const expiresIn =
    typeof token.expires_in === "number" && Number.isFinite(token.expires_in) ? token.expires_in : undefined;
  return { accessToken: token.access_token, expiresIn };
}

/** Shares in-flight Drive token refreshes across concurrent callers without letting one cancellation abort other subscribers. */
export class DriveTokenManager {
  private readonly cache = new Map<string, CachedDriveToken>();
  private readonly inflight = new Map<string, InflightDriveRefresh>();

  constructor(
    private readonly send: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
    private readonly maxEntries = 64,
  ) {
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 1024)
      throw new RangeError("Invalid Drive token capacity");
  }

  async acquire(
    credentials: DriveCredentials,
    signal?: AbortSignal,
    send: typeof fetch = this.send,
  ): Promise<{ key: string; accessToken: string }> {
    assertNotAborted(signal);
    const key = driveCredentialKey(credentials);
    const cached = this.cache.get(key);
    if (cached) {
      if (cached.expiresAt > this.now()) return { key, accessToken: cached.accessToken };
      this.cache.delete(key);
    }
    const existing = this.inflight.get(key);
    const entry =
      existing && !existing.controller.signal.aborted
        ? ((existing.subscribers += 1), existing)
        : this.startRefresh(key, credentials, send);
    const accessToken = await this.subscribe(key, entry, signal);
    return { key, accessToken };
  }

  invalidate(key: string, accessToken: string) {
    if (this.cache.get(key)?.accessToken === accessToken) this.cache.delete(key);
  }

  private startRefresh(key: string, credentials: DriveCredentials, send: typeof fetch): InflightDriveRefresh {
    if (this.inflight.size >= this.maxEntries) throw new StorageBrowseError("unavailable", 503);
    const controller = new AbortController();
    const entry: InflightDriveRefresh = {
      controller,
      subscribers: 1,
      promise: Promise.resolve(""),
    };
    entry.promise = refreshDriveAccessToken(credentials, send, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted && this.inflight.get(key) === entry) {
          if (result.expiresIn !== undefined && result.expiresIn >= 120) {
            this.store(key, result.accessToken, result.expiresIn);
          }
        }
        return result.accessToken;
      })
      .finally(() => {
        if (this.inflight.get(key) === entry) this.inflight.delete(key);
      });
    void entry.promise.catch(() => {});
    this.inflight.set(key, entry);
    return entry;
  }

  private subscribe(key: string, entry: InflightDriveRefresh, signal?: AbortSignal): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let detached = false;
      const onAbort = () => {
        if (!detach()) return;
        if (entry.subscribers === 0 && this.inflight.get(key) === entry) {
          this.inflight.delete(key);
          entry.controller.abort();
        }
        reject(new OAuthError("authorizationUnavailable"));
      };
      const detach = () => {
        if (detached) return false;
        detached = true;
        signal?.removeEventListener("abort", onAbort);
        entry.subscribers -= 1;
        return true;
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (accessToken) => {
          if (!detach()) return;
          if (signal?.aborted) reject(new OAuthError("authorizationUnavailable"));
          else resolve(accessToken);
        },
        (error) => {
          if (!detach()) return;
          reject(error);
        },
      );
    });
  }

  private store(key: string, accessToken: string, expiresIn: number) {
    const now = this.now();
    for (const [cachedKey, value] of this.cache) {
      if (value.expiresAt <= now) this.cache.delete(cachedKey);
    }
    if (!this.cache.has(key) && this.cache.size >= this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    const ttlMs = Math.min(expiresIn - 60, 3000) * 1000;
    this.cache.set(key, { accessToken, expiresAt: now + ttlMs });
  }
}

function mapDriveEntries(files: unknown[]): StorageBrowserEntry[] {
  const entries: StorageBrowserEntry[] = [];
  for (const row of files as Record<string, unknown>[]) {
    if (!row || typeof row.id !== "string" || !idPattern.test(row.id) || typeof row.name !== "string") continue;
    if (row.mimeType === folderMime) {
      entries.push({ kind: "folder", id: row.id, name: row.name });
      continue;
    }
    const bytes = typeof row.size === "string" ? Number(row.size) : NaN;
    const googleDocument = typeof row.mimeType === "string" && row.mimeType.startsWith("application/vnd.google-apps.");
    const capabilities = row.capabilities as { canDownload?: boolean } | undefined;
    entries.push({
      kind: "file",
      id: row.id,
      name: row.name,
      ...(Number.isSafeInteger(bytes) && bytes >= 0 ? { bytes } : {}),
      ...(typeof row.modifiedTime === "string" && Number.isFinite(Date.parse(row.modifiedTime))
        ? { modified: row.modifiedTime }
        : {}),
      ...(googleDocument || capabilities?.canDownload === false
        ? { openUrl: safeGoogleUrl(row.webViewLink) }
        : { download: true }),
    });
  }
  return entries;
}

function folderParent(folder: Record<string, unknown> | null) {
  return folder &&
    Array.isArray(folder.parents) &&
    typeof folder.parents[0] === "string" &&
    idPattern.test(folder.parents[0])
    ? folder.parents[0]
    : "";
}

function recordId(id: string) {
  if (!idPattern.test(id)) throw new StorageBrowseError("invalidPath", 400);
  return "/" + id;
}

function notFound(): never {
  throw new StorageBrowseError("missing", 404);
}

export async function driveBrowser(
  secret: Record<string, unknown>,
  send: typeof fetch = fetch,
  options?: DriveBrowserOptions,
) {
  const browserSignal = options?.signal;
  assertNotAborted(browserSignal);
  const credentials = parseDriveCredentials(secret);
  const http = new OAuthHttp(send, 15000, 1024 * 1024);
  let tokenKey: string | undefined;
  let accessToken: string;
  if (options?.tokens) {
    const acquired = await options.tokens.acquire(credentials, browserSignal, send);
    tokenKey = acquired.key;
    accessToken = acquired.accessToken;
  } else {
    accessToken = (await refreshDriveAccessToken(credentials, send, browserSignal)).accessToken;
  }
  const headers = { authorization: "Bearer " + accessToken };
  const invalidateToken = () => {
    if (tokenKey && options?.tokens) options.tokens.invalidate(tokenKey, accessToken);
  };
  async function read(path: string, query: Record<string, string>, signal?: AbortSignal) {
    assertNotAborted(signal);
    const url = driveApi + path + "?" + new URLSearchParams(query);
    try {
      return await http.request(url, { headers, signal });
    } catch (error) {
      if (error instanceof OAuthError && error.status === 404) notFound();
      if (error instanceof OAuthError && error.code === "authorizationRejected") {
        if (error.status === 401 || error.status === 403) invalidateToken();
        throw new StorageBrowseError("denied", 403);
      }
      throw error;
    }
  }
  return {
    async list(id: string, cursor: string, signal?: AbortSignal) {
      const effective = mergeSignals(browserSignal, signal);
      assertNotAborted(effective);
      const path = recordId(id || "root");
      const listController = new AbortController();
      const onAbort = () => listController.abort(effective?.reason);
      if (effective) {
        if (effective.aborted) listController.abort(effective.reason);
        else effective.addEventListener("abort", onAbort, { once: true });
      }
      try {
        const [data, folder] = await Promise.all([
          read(
            "",
            {
              q: `'${id || "root"}' in parents and trashed = false`,
              fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,capabilities(canDownload))",
              pageSize: "80",
              orderBy: "folder,name_natural",
              supportsAllDrives: "true",
              includeItemsFromAllDrives: "true",
              ...(cursor ? { pageToken: cursor } : {}),
            },
            listController.signal,
          ),
          id
            ? read(
                path,
                { fields: "id,name,mimeType,parents,trashed", supportsAllDrives: "true" },
                listController.signal,
              )
            : null,
        ]);
        assertNotAborted(effective);
        if (folder && (folder.mimeType !== folderMime || folder.trashed || typeof folder.name !== "string")) notFound();
        if (!Array.isArray(data.files)) throw new StorageBrowseError("unavailable", 503);
        return {
          path: folder ? [{ id, name: String(folder.name) }] : [],
          parent: folderParent(folder),
          entries: mapDriveEntries(data.files),
          next: typeof data.nextPageToken === "string" ? data.nextPageToken : "",
        };
      } catch (error) {
        listController.abort();
        throw error;
      } finally {
        effective?.removeEventListener("abort", onAbort);
      }
    },
    async download(id: string, signal: AbortSignal) {
      const effective = mergeSignals(browserSignal, signal);
      assertNotAborted(effective);
      const path = recordId(id);
      const file = await read(
        path,
        {
          fields: "id,name,mimeType,trashed,capabilities(canDownload)",
          supportsAllDrives: "true",
        },
        effective,
      );
      assertNotAborted(effective);
      if (file.trashed || typeof file.name !== "string" || typeof file.mimeType !== "string") notFound();
      if (
        file.mimeType.startsWith("application/vnd.google-apps.") ||
        (file.capabilities as { canDownload?: boolean } | undefined)?.canDownload === false
      )
        throw new StorageBrowseError("denied", 403);
      const mediaSignal = effective
        ? AbortSignal.any([effective, AbortSignal.timeout(15 * 60_000)])
        : AbortSignal.timeout(15 * 60_000);
      const response = await requestWithAbort(
        send,
        driveApi + path + "?alt=media&supportsAllDrives=true",
        { headers },
        mediaSignal,
      );
      if (mediaSignal.aborted) {
        discardResponse(response);
        throw new OAuthError("authorizationUnavailable");
      }
      if (response.status === 200) return { response, name: file.name, signal: mediaSignal };
      discardResponse(response);
      if (response.status === 404) return notFound();
      if ([401, 403].includes(response.status)) {
        invalidateToken();
        throw new StorageBrowseError("denied", 403);
      }
      throw new StorageBrowseError("unavailable", 503);
    },
  };
}
