import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  storageBrowserApiPath,
  storageBrowserConnectionId,
  storageBrowserDownloadPath,
  type StorageBrowserPage,
} from "../../shared/workspace-tools/storage-browser.js";
import { respondJson } from "../http/respond.js";
import { executeMatchedRoute, type Route, type RouteContext } from "../http/router.js";
import { driveBrowser } from "./browser-drive.js";
import { StorageBrowseError } from "./browser-errors.js";
import { ObjectStorageError } from "./contracts.js";
import type { StorageRegistration } from "./registration.js";
import { objectBrowserKey } from "./s3-list.js";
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

type BrowserConnection = NonNullable<Awaited<ReturnType<StorageRegistration["browseConnection"]>>>;

async function listStorage(
  connection: BrowserConnection,
  folder: string,
  cursor: string,
  signal: AbortSignal,
): Promise<Omit<StorageBrowserPage, "provider" | "name">> {
  if ("secret" in connection) {
    const drive = await driveBrowser(connection.secret);
    return { location: connection.account, ...(await drive.list(folder, cursor)) };
  }
  const { profile, client } = connection.target;
  const base = profile.prefix ? profile.prefix + "/" : "";
  if (folder && (!objectBrowserKey(folder, true) || !folder.startsWith(base))) invalid();
  const current = folder || base;
  let prefix = base;
  const path = current
    .slice(base.length)
    .split("/")
    .filter(Boolean)
    .map((part) => {
      prefix += part + "/";
      return { name: part, id: prefix };
    });
  return {
    location: [profile.bucket, profile.prefix].filter(Boolean).join("/"),
    path,
    parent: path.at(-2)?.id ?? "",
    ...(await client.listDirectory(current, cursor, signal)),
  };
}

async function downloadStorage(connection: BrowserConnection, file: string, signal: AbortSignal) {
  if ("secret" in connection) {
    const drive = await driveBrowser(connection.secret);
    return drive.download(file, signal);
  }
  const { profile, client } = connection.target;
  const base = profile.prefix ? profile.prefix + "/" : "";
  if (!file.startsWith(base) || !objectBrowserKey(file)) invalid();
  return { name: file.split("/").at(-1)!, response: await client.browserDownload(file, signal) };
}

async function sendDownload({ res }: RouteContext, { name, response }: Awaited<ReturnType<typeof downloadStorage>>) {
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
  if (response.body) await pipeline(Readable.from(response.body), res);
  else res.end();
}

function browserFailure(context: RouteContext, error: unknown) {
  if (context.res.destroyed) return;
  if (context.res.headersSent) context.res.destroy();
  else respondFailure(context, error);
}

export function storageBrowserRoutes(options: {
  storage: StorageRegistration;
  authenticationConfigured(): boolean;
  administrator(context: RouteContext): boolean;
}): Route[] {
  return [
    {
      path: [storageBrowserApiPath, storageBrowserDownloadPath],
      method: "GET",
      async handler(context) {
        const { url, res } = context;
        if (!options.authenticationConfigured() || !options.administrator(context))
          return respondJson(res, 403, { error: { messageId: "storageConnections.administrator" } }, headers);
        const controller = new AbortController();
        const close = () => controller.abort();
        res.once("close", close);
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
                const registered = await options.storage.browseConnection(connection);
                if (!registered) throw new StorageBrowseError("missing", 404);
                if (file) return sendDownload(context, await downloadStorage(registered, file, controller.signal));
                const { provider, name } = registered;
                const page = await listStorage(registered, folder, cursor, controller.signal);
                respondJson(res, 200, { name, provider, ...page }, headers);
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
