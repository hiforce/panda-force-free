import type { MetadataStore } from "../../shared/async-value.js";
import { respondJson } from "../http/respond.js";
import { parseJson, type Route } from "../http/router.js";
import type {
  DocumentDetail,
  DocumentFolder,
  DocumentRecord,
  DocumentSpace,
} from "../../shared/documents/contracts.js";
import { withDocumentRoutePolicy } from "./protection.js";
import { text } from "./validation.js";

type ProjectLibrary = MetadataStore<{
  overview(project: string): { library: DocumentSpace | null; folders: DocumentFolder[] };
  create(project: string, value: Record<string, unknown>): DocumentDetail;
  createFolder(project: string, path: unknown): DocumentFolder;
  moveFolder(project: string, value: Record<string, unknown>): DocumentFolder;
  removeFolder(project: string, value: Record<string, unknown>): { documents: number };
  moveDocument(project: string, value: Record<string, unknown>): DocumentDetail;
  trashList(project: string): DocumentRecord[];
  restore(project: string, id: unknown): DocumentDetail;
  trash(project: string, value: Record<string, unknown>): void;
}>;

export function projectLibraryRoutes(library: ProjectLibrary): Route[] {
  const project = (url: URL) => text(url.searchParams.get("project"), 128);
  return withDocumentRoutePolicy([
    {
      path: "/api/project-documents",
      method: ["GET", "POST"],
      guards: [parseJson(8192, "POST")],
      handler: async ({ req, json, res, url }) => {
        if (req.method === "GET") return respondJson(res, 200, await library.overview(project(url)));
        const input = json!;
        respondJson(res, 201, await library.create(text(input.projectId, 128), input));
      },
    },
    {
      path: "/api/project-documents/folders",
      method: ["POST", "PUT", "DELETE"],
      guards: [parseJson(8192)],
      handler: async ({ req, json, res }) => {
        const input = json!,
          projectId = text(input.projectId, 128);
        const result =
          req.method === "POST"
            ? { folder: await library.createFolder(projectId, input.path) }
            : req.method === "PUT"
              ? { folder: await library.moveFolder(projectId, input) }
              : await library.removeFolder(projectId, input);
        respondJson(res, 200, result);
      },
    },
    {
      path: "/api/project-documents/location",
      method: "PUT",
      guards: [parseJson(8192)],
      handler: async ({ json, res }) => {
        const input = json!;
        respondJson(res, 200, await library.moveDocument(text(input.projectId, 128), input));
      },
    },
    {
      path: "/api/project-documents/trash",
      method: ["GET", "POST", "DELETE"],
      guards: [parseJson(8192, ["POST", "DELETE"])],
      handler: async ({ req, json, res, url }) => {
        if (req.method === "GET") return respondJson(res, 200, { documents: await library.trashList(project(url)) });
        const input = json!,
          projectId = text(input.projectId, 128);
        if (req.method === "POST") return respondJson(res, 200, await library.restore(projectId, input.id));
        await library.trash(projectId, input);
        respondJson(res, 200, { ok: true });
      },
    },
  ]);
}
