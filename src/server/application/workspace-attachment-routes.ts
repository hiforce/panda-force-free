import { reportDiagnostic } from "../../shared/diagnostics.js";
import { saveAttachment } from "../workspace/attachments.js";
import { ensureAttachmentWorkspace } from "../workspace/attachment-workspace.js";
import { errorCode, errorMessage, errorStatus } from "../../shared/errors.js";
import type { RuntimeServices } from "./runtime-services.js";
import { respondJson } from "../http/respond.js";
import type { Route } from "../http/router.js";

/** Owns attachment staging and authenticated object-storage redirects. */
export function workspaceAttachmentRoutes({
  attachmentStorage,
  attachmentRoot,
  browseRoots,
  threadHub,
  projectWorkspaces,
}: Pick<
  RuntimeServices,
  "attachmentStorage" | "attachmentRoot" | "browseRoots" | "threadHub" | "projectWorkspaces"
>): Route[] {
  return [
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
  ];
}
