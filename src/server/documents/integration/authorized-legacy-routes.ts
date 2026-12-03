import { executeMatchedRoute, type Route, type RouteContext } from "../../http/router.js";
import { readJsonBody } from "../../http/body.js";
import { documentRouteProtection, documentSpaceBodies, readDocumentSpaceBody } from "../protection.js";
import { text } from "../validation.js";

type Result<T> = T | Promise<T>;
export interface LegacyDocumentScopeReads {
  service: {
    record(id: string, options?: { includeTrashed: boolean }): Result<{ spaceId: string }>;
    space(id: string): Result<{ projectId: string }>;
  };
  assets: { metadata(id: string): Result<{ documentId: string }> };
  placements: { get(id: string): Result<{ documentId: string; spaceId: string }> };
  languages: { list(id: string): Result<{ id: string }[]> };
}

type ProjectLookup = (id: unknown) => Promise<string>;
type DocumentProjectLookup = (id: unknown, options?: { includeTrashed: boolean }) => Promise<string>;

function legacyBody(req: RouteContext["req"]) {
  return readJsonBody(req, 6 * 1024 * 1024);
}

async function documentProjects(
  { req, url }: RouteContext,
  reads: Pick<LegacyDocumentScopeReads, "assets" | "languages">,
  document: ProjectLookup,
): Promise<string[] | undefined> {
  const path = url.pathname;
  if (path === "/api/document-assets/content") {
    const asset = await reads.assets.metadata(text(url.searchParams.get("id"), 128));
    return [await document(asset.documentId)];
  }
  if (path === "/api/document-assets") return [await document(url.searchParams.get("document"))];
  if (path === "/api/documents/detail" || path === "/api/documents/revisions")
    return [await document(url.searchParams.get("id"))];
  if (path === "/api/documents/import-assets") return [await document((await legacyBody(req)).id)];
  if (path === "/api/document-languages") {
    const id = text(url.searchParams.get("id"), 128);
    const projects = [await document(id)];
    if (req.method === "POST") projects.push(await document((await legacyBody(req)).otherId));
    if (req.method === "GET") {
      for (const item of await reads.languages.list(id)) projects.push(await document(item.id));
    }
    return projects;
  }
}

async function spaceProjects({ req, url }: RouteContext, space: ProjectLookup): Promise<string[] | undefined> {
  const path = url.pathname;
  if (path === "/api/documents")
    return [await space(req.method === "GET" ? url.searchParams.get("space") : (await legacyBody(req)).spaceId)];
  if (path === "/api/document-spaces")
    return [text(req.method === "GET" ? url.searchParams.get("project") : (await legacyBody(req)).projectId, 128)];
  if (path.startsWith("/api/document-spaces/") && path !== "/api/document-spaces/inspect") {
    const command = Object.values(documentSpaceBodies).find(
      (route) => route.path === path && route.method === req.method,
    );
    const target = command ? (await readDocumentSpaceBody(req, command)).target : url.searchParams.get("id");
    return [await space(target)];
  }
}

async function placementProjects(
  { req, url }: RouteContext,
  placements: LegacyDocumentScopeReads["placements"],
  space: ProjectLookup,
  document: DocumentProjectLookup,
): Promise<string[]> {
  const path = url.pathname;
  if (path === "/api/document-placements") {
    const input =
      req.method === "GET"
        ? { documentId: url.searchParams.get("document"), spaceId: url.searchParams.get("space") }
        : await legacyBody(req);
    const projects: string[] = [];
    if (input.documentId) projects.push(await document(input.documentId));
    if (input.spaceId) projects.push(await space(input.spaceId));
    return projects;
  }
  if (path.startsWith("/api/document-placements/")) {
    const placement = await placements.get(text(url.searchParams.get("id"), 128));
    // Cleanup still authorizes the source project while the original is in the trash.
    const sourceProject = await document(placement.documentId, {
      includeTrashed: path === "/api/document-placements/detail" && req.method === "DELETE",
    });
    return [sourceProject, await space(placement.spaceId)];
  }
  return [];
}

async function legacyProjects(
  context: RouteContext,
  reads: LegacyDocumentScopeReads,
  space: ProjectLookup,
  document: DocumentProjectLookup,
): Promise<string[]> {
  const { req, url } = context;
  if (url.pathname.startsWith("/api/project-documents") || url.pathname.startsWith("/api/project-document-tree"))
    return [text(req.method === "GET" ? url.searchParams.get("project") : (await legacyBody(req)).projectId, 128)];

  return (
    (await documentProjects(context, reads, document)) ??
    (await spaceProjects(context, space)) ??
    (await placementProjects(context, reads.placements, space, document))
  );
}

/** Global document, revision and image IDs resolve to their current project before any response or mutation. */
export function authorizedLegacyDocumentRoutes(
  routes: Route[],
  reads: LegacyDocumentScopeReads,
  authorize: (context: RouteContext, project: string) => Promise<void>,
): Route[] {
  const space: ProjectLookup = async (id) => (await reads.service.space(text(id, 128))).projectId;
  const document: DocumentProjectLookup = async (id, options) =>
    space((await reads.service.record(text(id, 128), options)).spaceId);
  return routes.map((route) => ({
    path: route.path,
    method: route.method,
    handler: documentRouteProtection(async (context) => {
      const projects = await legacyProjects(context, reads, space, document);
      for (const project of new Set(projects)) await authorize(context, project);
      await executeMatchedRoute(route, context);
    }),
  }));
}
