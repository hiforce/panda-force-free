import { reportDiagnostic } from "../../shared/diagnostics.js";
import { saveAttachment } from "../workspace/attachments.js";
import { ensureAttachmentWorkspace } from "../workspace/attachment-workspace.js";
import { readWorkspaceContext } from "../workspace/context.js";
import { listWorkspaceEntries } from "../workspace/entries.js";
import { resolveLocalFile } from "../workspace/files.js";
import { isDirectory, listFolders, resolveBrowsePath } from "../workspace/folders.js";
import { readGitDiff, readGitHistory, readGitStatus } from "../workspace/git.js";
import { resolveLocalImage } from "../workspace/images.js";
import { searchWorkspaceFiles } from "../workspace/search.js";
import { errorCode, errorMessage, errorStatus } from "../../shared/errors.js";
import type { RuntimeServices } from "./runtime-services.js";
import { respondBadRequest, respondJson, respondReadJson } from "../http/respond.js";
import type { Route } from "../http/router.js";
import { streamResponseFile } from "../http/file-stream.js";
import { WorkspaceSlidePreviews } from "../workspace/slide-preview.js";
import { respondCreativeInline } from "../creative/assets/inline.js";

function encodeContentDispositionFilename(filename: string) {
  return encodeURIComponent(filename).replace(
    /[!'()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Owns workspace routes. Dependencies are supplied by the composition root. */
export function workspaceRoutes({
  attachmentStorage,
  imageThumbnail,
  homeDir,
  defaultCwd,
  browseRoots,
  attachmentRoot,
  imageRoots,
  fileRoots,
  threadHub,
  projectWorkspaces,
  directoryPolicy,
}: Pick<
  RuntimeServices,
  | "attachmentStorage"
  | "imageThumbnail"
  | "homeDir"
  | "defaultCwd"
  | "browseRoots"
  | "attachmentRoot"
  | "imageRoots"
  | "fileRoots"
  | "threadHub"
  | "projectWorkspaces"
  | "directoryPolicy"
>): Route[] {
  const slidePreviews = new WorkspaceSlidePreviews();
  return [
    {
      path: "/api/composer/history",
      method: "GET",
      handler: async ({ req, res, url }) => {
        if (
          [...url.searchParams.keys()].some((key) => !["cursor", "limit"].includes(key)) ||
          [...url.searchParams.keys()].some((key) => url.searchParams.getAll(key).length > 1)
        )
          return respondJson(res, 400, { messageId: "composer.historyUnavailable" });
        const limit = url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : 20;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50)
          return respondJson(res, 400, { messageId: "composer.historyUnavailable" });
        const started = performance.now();
        const page = await threadHub.readComposerHistoryPage({
          cursor: url.searchParams.get("cursor") ?? undefined,
          limit,
          ...(directoryPolicy.allowExternal
            ? {}
            : {
                includeSession: async (id) => {
                  try {
                    return directoryPolicy.remember(await threadHub.getThreadMetadata(id));
                  } catch {
                    return false;
                  }
                },
              }),
        });
        res.setHeader("Server-Timing", `input-history;dur=${(performance.now() - started).toFixed(2)}`);
        respondReadJson(req, res, 200, page);
      },
      onError({ res }, error) {
        reportDiagnostic("composer.history", error);
        respondJson(res, errorCode(error) === "composer_history_cursor" ? 409 : 500, {
          messageId: "composer.historyUnavailable",
        });
      },
    },
    {
      path: "/api/attachments",
      method: "POST",
      handler: async ({ req, res, url }) => {
        try {
          let root = attachmentRoot;
          if (!attachmentStorage) {
            const threadId = url.searchParams.get("threadId"),
              projectId = url.searchParams.get("projectId");
            const cwd = threadId
              ? (await threadHub.getThreadMetadata(threadId)).cwd
              : projectId
                ? (await projectWorkspaces.ensure(projectId)).path
                : url.searchParams.get("cwd");
            // Older clients without a destination keep their persistent staging location.
            if (cwd) root = ensureAttachmentWorkspace(cwd, browseRoots).input;
            else if (threadId || projectId) throw new Error("Attachment workspace is unavailable");
          }
          const attachment = await saveAttachment(req, root, url.searchParams.get("name"), attachmentStorage);
          respondJson(res, 201, { attachment });
        } catch (error) {
          respondJson(res, errorStatus(error) || 400, {
            error: errorCode(error) ? "Could not save attachment" : errorMessage(error),
          });
        }
      },
    },
    {
      path: "/api/attachments/read",
      method: ["GET", "HEAD"],
      handler: async ({ res, url }) => {
        try {
          if (!attachmentStorage) throw new Error("OSS attachment storage is disabled");
          const location = await attachmentStorage.readUrl(url.searchParams.get("url"));
          res.writeHead(302, { location, "cache-control": "private, no-store", "referrer-policy": "no-referrer" });
          res.end();
        } catch (error) {
          reportDiagnostic("attachments.read", error);
          respondJson(res, 404, { error: "Attachment unavailable" });
        }
      },
    },
    {
      path: "/api/workspace/context",
      onError: respondBadRequest,
      handler: ({ res, url }) => {
        const context = readWorkspaceContext(url.searchParams.get("cwd") || defaultCwd, browseRoots);
        respondJson(res, 200, context);
      },
    },
    {
      path: "/api/files/search",
      onError: respondBadRequest,
      handler: async ({ res, url }) => {
        const cwd = url.searchParams.get("cwd") || defaultCwd;
        const query = url.searchParams.get("query") || "";
        const items = await searchWorkspaceFiles(cwd, query, { allowedRoots: browseRoots, limit: 30 });
        respondJson(res, 200, { cwd, query, items });
      },
    },
    {
      path: "/api/workspace/tree",
      method: "GET",
      onError: respondBadRequest,
      handler: ({ res, url }) => {
        const cwd = url.searchParams.get("cwd") || defaultCwd;
        const path = url.searchParams.get("path") || "";
        const result = listWorkspaceEntries(cwd, path, { allowedRoots: fileRoots });
        respondJson(res, 200, result);
      },
    },
    {
      path: ["/api/git/status", "/api/git/diff", "/api/git/history"],
      method: "GET",
      onError: respondBadRequest,
      handler: ({ res, url }) => {
        const cwd = url.searchParams.get("cwd") || defaultCwd;
        let result;
        if (url.pathname === "/api/git/status") result = readGitStatus(cwd, fileRoots);
        else if (url.pathname === "/api/git/diff")
          result = readGitDiff(cwd, url.searchParams.get("path"), {
            allowedRoots: fileRoots,
            scope: url.searchParams.get("scope") || "head",
            commit: url.searchParams.get("commit") || "",
          });
        else
          result = readGitHistory(cwd, url.searchParams.get("path"), {
            allowedRoots: fileRoots,
            limit: Number(url.searchParams.get("limit") || 50),
          });
        respondJson(res, 200, result);
      },
    },
    {
      path: "/api/files/download",
      method: "GET",
      handler: async ({ req, res, url }) => {
        try {
          const file = resolveLocalFile(url.searchParams.get("path"), {
            cwd: url.searchParams.get("cwd") || defaultCwd,
            home: homeDir,
            // Uploaded files remain downloadable without exposing their directory in the browser.
            allowedRoots: [...fileRoots, attachmentRoot],
          });
          await streamResponseFile(req, res, file.path, {
            "content-type": "application/octet-stream",
            "content-length": String(file.size),
            "content-disposition": `attachment; filename="download"; filename*=UTF-8''${encodeContentDispositionFilename(file.filename)}`,
            "cache-control": "no-store",
            "cross-origin-resource-policy": "same-origin",
            "x-content-type-options": "nosniff",
          });
        } catch (error) {
          reportDiagnostic("files.download", error);
          respondJson(res, 404, { error: "File unavailable" });
        }
      },
    },
    {
      path: "/api/files/slide-preview",
      method: "GET",
      handler: async (ctx) => {
        const { req, res, url } = ctx;
        const controller = new AbortController();
        const disconnect = () => {
          if (!res.writableEnded) controller.abort();
        };
        req.once("aborted", disconnect);
        res.once("close", disconnect);
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(45000)]);
        try {
          const rendered = await slidePreviews.read(
            url.searchParams.get("path"),
            {
              cwd: url.searchParams.get("cwd") || defaultCwd,
              home: homeDir,
              allowedRoots: [...fileRoots, attachmentRoot],
            },
            Number(url.searchParams.get("page") || 1),
            signal,
          );
          signal.throwIfAborted();
          res.setHeader("x-panda-slide-count", rendered.pages);
          respondCreativeInline(ctx, rendered.bytes, "image/png", "slide.png", rendered.digest);
        } catch (error) {
          if (!res.destroyed) {
            const code = errorStatus(error);
            respondJson(res, [400, 409, 413, 429, 503].includes(code) ? code : 404, {
              error: "Slide preview unavailable",
            });
          }
        } finally {
          req.removeListener("aborted", disconnect);
          res.removeListener("close", disconnect);
        }
      },
    },
    {
      path: "/api/images/local",
      method: "GET",
      handler: async ({ req, res, url }) => {
        try {
          const image = resolveLocalImage(url.searchParams.get("path"), {
            cwd: url.searchParams.get("cwd") || defaultCwd,
            home: homeDir,
            allowedRoots: imageRoots,
          });
          const download = url.searchParams.get("download") === "1";
          const thumbnail = !download && url.searchParams.get("thumbnail") === "1";
          const headers = {
            "content-type": thumbnail ? "image/webp" : image.contentType,
            "content-disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeContentDispositionFilename(thumbnail ? `${image.filename}.webp` : image.filename)}`,
            "cache-control": download ? "private, no-store" : thumbnail ? "private, no-cache" : "private, max-age=60",
            "cross-origin-resource-policy": "same-origin",
            "x-content-type-options": "nosniff",
          };
          if (thumbnail) {
            const bytes = await imageThumbnail(image);
            res.writeHead(200, { ...headers, "content-length": String(bytes.length) });
            res.end(bytes);
          } else await streamResponseFile(req, res, image.path, headers);
        } catch (error) {
          respondJson(res, errorStatus(error) === 503 ? 503 : 404, { error: "Image unavailable" });
        }
      },
    },
    {
      path: "/api/folders",
      onError: respondBadRequest,
      handler: ({ res, url }) => {
        const path = resolveBrowsePath(
          url.searchParams.get("path") || (directoryPolicy.allowExternal ? "~" : defaultCwd),
          browseRoots,
          homeDir,
        );
        if (!isDirectory(path)) throw new Error("Directory not found");
        respondJson(res, 200, listFolders(path, browseRoots));
      },
    },
  ];
}
