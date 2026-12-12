import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";
import { defaultStorageProviderDescriptor } from "../../shared/storage/connection-catalog.js";
import {
  storageBrowserApiPath,
  storageBrowserConnectionId,
  storageBrowserDownloadPath,
} from "../../shared/workspace-tools/storage-browser.js";
import { respondJson } from "../http/respond.js";
import { executeMatchedRoute, type Route, type RouteContext } from "../http/router.js";
import { driveBrowser, DriveTokenManager } from "./browser-drive.js";
import { StorageBrowseError } from "./browser-errors.js";
import { ObjectStorageError } from "./contracts.js";
import {
  descriptorPresentation,
  openObjectTargetBrowserSession,
  type StorageBrowserRuntime,
  type StorageBrowserSession,
} from "./protocol-adapters.js";
import type { StorageRegistration } from "./registration.js";
import { s3UriEncode } from "./sigv4.js";

const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };

function invalid(): never {
  throw new StorageBrowseError("invalidPath", 400);
}
function respondFailure(context: RouteContext, error: unknown) {
  if (error instanceof StorageBrowseError)
    return respondJson(context.res, error.status, { error: { messageId: `storageBrowser.${error.label}` } }, headers);
  if (error instanceof ObjectStorageError) {
    if (error.code === "storageDenied") return respondFailure(context, new StorageBrowseError("denied", 403));
    if (error.status === 404) return respondFailure(context, new StorageBrowseError("missing", 404));
    if (error.code === "storageInvalidConfiguration")
      return respondFailure(context, new StorageBrowseError("invalidPath", 400));
  }
  respondFailure(context, new StorageBrowseError("unavailable", 503));
}

async function resolveBrowserSession(
  storage: StorageRegistration,
  connectionId: string,
  signal: AbortSignal,
  runtime: StorageBrowserRuntime,
): Promise<StorageBrowserSession | null> {
  if (typeof storage.openBrowser === "function") {
    return storage.openBrowser(connectionId, signal, runtime);
  }
  const legacy = await storage.browseConnection(connectionId);
  if (!legacy) return null;
  if ("secret" in legacy) {
    const drive = await driveBrowser(legacy.secret, runtime.send, { signal, tokens: runtime.driveTokens });
    return {
      name: legacy.name,
      provider: legacy.provider,
      presentation: descriptorPresentation(defaultStorageProviderDescriptor(legacy.provider)),
      async list(folder, cursor, callSignal) {
        return { location: legacy.account, ...(await drive.list(folder, cursor, callSignal)) };
      },
      async download(file, callSignal) {
        return drive.download(file, callSignal);
      },
    };
  }
  return openObjectTargetBrowserSession(legacy.provider, legacy.name, legacy.target);
}

async function sendDownload(
  { res }: RouteContext,
  { name, response, signal: downloadSignal }: { name: string; response: Response; signal: AbortSignal },
  signal: AbortSignal,
) {
  signal = AbortSignal.any([signal, downloadSignal]);
  if (signal.aborted || res.destroyed) {
    void response.body?.cancel().catch(() => {});
    if (!res.destroyed && !res.writableEnded) throw new StorageBrowseError("unavailable", 503);
    return;
  }
  const length = response.headers.get("content-length");
  res.writeHead(200, {
    ...headers,
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename="download"; filename*=UTF-8''${s3UriEncode(name.replace(/[\p{Cc}\p{Cs}]/gu, "_"))}`,
    "cross-origin-resource-policy": "same-origin",
    ...(length && /^\d+$/.test(length) && !response.headers.has("content-encoding")
      ? { "content-length": length }
      : {}),
  });
  if (!response.body) {
    res.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>), res, { signal });
  } catch (error) {
    if (!response.body.locked) void response.body.cancel().catch(() => {});
    throw error;
  }
}

function browserFailure(context: RouteContext, error: unknown) {
  if (context.res.destroyed || context.res.writableEnded) return;
  if (context.res.headersSent) context.res.destroy();
  else respondFailure(context, error);
}

export function storageBrowserRoutes(options: {
  storage: StorageRegistration;
  authenticationConfigured(): boolean;
  administrator(context: RouteContext): boolean;
  driveTokens?: DriveTokenManager;
  send?: typeof fetch;
}): Route[] {
  const send = options.send ?? fetch;
  const driveTokens = options.driveTokens ?? new DriveTokenManager(send);
  const runtime: StorageBrowserRuntime = { driveTokens, send };
  return [
    {
      path: [storageBrowserApiPath, storageBrowserDownloadPath],
      method: "GET",
      async handler(context) {
        const { url, res } = context;
        if (!options.authenticationConfigured() || !options.administrator(context))
          return respondJson(res, 403, { error: { messageId: "storageConnections.administrator" } }, headers);
        const controller = new AbortController();
        const close = () => {
          if (!res.writableEnded) controller.abort();
        };
        if (res.destroyed && !res.writableEnded) controller.abort();
        else res.once("close", close);
        try {
          await executeMatchedRoute(
            {
              onError: browserFailure,
              async handler() {
                const connection = url.searchParams.get("connection");
                const cursor = url.searchParams.get("cursor") || "";
                const folder = url.searchParams.get("folder") || "";
                const download = url.pathname === storageBrowserDownloadPath;
                const file = download ? url.searchParams.get("file") : null;
                if (
                  !connection ||
                  !storageBrowserConnectionId(connection) ||
                  cursor.length > 8192 ||
                  /[\p{Cc}\p{Cs}]/u.test(cursor) ||
                  (download && !file)
                )
                  invalid();
                const session = await resolveBrowserSession(options.storage, connection, controller.signal, runtime);
                if (controller.signal.aborted) return;
                if (!session) throw new StorageBrowseError("missing", 404);
                if (file) {
                  if (!session.download) throw new StorageBrowseError("denied", 403);
                  return sendDownload(context, await session.download(file, controller.signal), controller.signal);
                }
                const page = await session.list(folder, cursor, controller.signal);
                if (controller.signal.aborted || res.destroyed || res.writableEnded) return;
                respondJson(
                  res,
                  200,
                  {
                    name: session.name,
                    provider: session.provider,
                    ...(session.presentation ? { presentation: session.presentation } : {}),
                    ...page,
                  },
                  headers,
                );
              },
            },
            context,
          );
        } finally {
          res.off("close", close);
        }
      },
    },
  ];
}
