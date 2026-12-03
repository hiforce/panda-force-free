import { respondPrivateDocumentAsset } from "./private-response.js";
import { documentSpaceBodies, withDocumentRoutePolicy } from "./protection.js";
import { respondJson, respondReadJson } from "../http/respond.js";
import { parseJson, type Route, type RouteGuard } from "../http/router.js";
import { DocumentError } from "./errors.js";
import type { DocumentApplicationPort } from "./application-port.js";
import { readRequestBytes } from "../security/request-bytes.js";
import { MAX_ASSET_BYTES } from "./image-decoder.js";
import { text, expectedVersion } from "./validation.js";

export function documentRoutes(application: DocumentApplicationPort): Route[] {
  const { queries, commands, assets, languages, profiles } = application;
  const id = (url: URL) => text(url.searchParams.get("id"), 128);
  const requireId: RouteGuard = ({ url }) => {
    id(url);
  };
  return withDocumentRoutePolicy([
    ...(profiles
      ? [
          {
            path: "/api/document-spaces/source-profile",
            method: ["GET", "PUT"],
            guards: [requireId, parseJson(128 * 1024, "PUT")],
            handler: async ({ req, res, url, json }) => {
              const spaceId = id(url);
              if (req.method === "GET")
                return respondJson(res, 200, {
                  space: await queries.space(spaceId),
                  profile: await profiles.get(spaceId),
                });
              const input = json!;
              respondJson(res, 200, { space: await profiles.save(spaceId, input.profile, input.version) });
            },
          } satisfies Route,
          {
            path: "/api/document-spaces/source-profile/options",
            method: "GET",
            handler: async ({ res, url }) => respondJson(res, 200, await profiles.options(id(url))),
          } satisfies Route,
          {
            path: documentSpaceBodies.inspectProfile.path,
            method: documentSpaceBodies.inspectProfile.method,
            guards: [parseJson(documentSpaceBodies.inspectProfile.maximum)],
            handler: async ({ res, json }) => {
              const { files, locale, webp } = json!;
              if (!Array.isArray(files) || files.some((file) => typeof file !== "string") || typeof webp !== "boolean")
                throw new DocumentError("invalidInput");
              respondJson(
                res,
                200,
                await profiles.inspect(
                  text(json![documentSpaceBodies.inspectProfile.key], 128),
                  text(locale, 35),
                  files as string[],
                  webp,
                ),
              );
            },
          } satisfies Route,
        ]
      : []),
    {
      path: "/api/document-spaces/detail",
      method: "GET",
      handler: async ({ res, url }) => {
        respondJson(res, 200, { space: await queries.space(id(url)) });
      },
    },
    {
      path: "/api/document-themes",
      method: "GET",
      handler: async ({ res, url }) => {
        const engine = url.searchParams.get("engine") || "markdown";
        if (!["markdown", "hexo", "docusaurus"].includes(engine)) throw new DocumentError("invalidInput");
        respondJson(
          res,
          200,
          await queries.themes(engine as import("../../shared/documents/contracts.js").DocumentEngine),
        );
      },
    },
    {
      path: documentSpaceBodies.updateTheme.path,
      method: documentSpaceBodies.updateTheme.method,
      guards: [parseJson(documentSpaceBodies.updateTheme.maximum)],
      handler: async ({ res, json }) => {
        const input = json!;
        respondJson(res, 200, {
          space: await commands.updateTheme(text(input[documentSpaceBodies.updateTheme.key], 128), input),
        });
      },
    },
    {
      path: "/api/documents/import-assets",
      method: "POST",
      guards: [parseJson(4096)],
      handler: async ({ res, json }) => {
        const input = json!;
        respondJson(res, 200, await commands.importImages(text(input.id, 128), expectedVersion(input.revision)));
      },
    },
    {
      path: "/api/document-assets/content",
      method: "GET",
      handler: async ({ res, url }) => {
        const { asset, bytes } = await assets.content(id(url));
        respondPrivateDocumentAsset(res, asset, bytes);
      },
    },
    {
      path: "/api/document-assets",
      method: ["GET", "POST"],
      handler: async ({ req, res, url }) => {
        const documentId = text(url.searchParams.get("document"), 128);
        if (req.method === "GET") return respondJson(res, 200, { assets: await assets.list(documentId) });
        respondJson(res, 201, {
          asset: await assets.upload(
            documentId,
            text(url.searchParams.get("name"), 240),
            await readRequestBytes(req, MAX_ASSET_BYTES),
          ),
        });
      },
    },
    {
      path: "/api/document-languages",
      method: ["GET", "POST", "DELETE"],
      guards: [requireId, parseJson(undefined, "POST")],
      handler: async ({ req, res, url, json }) => {
        const documentId = id(url);
        const documents =
          req.method === "GET"
            ? await languages.list(documentId)
            : req.method === "DELETE"
              ? await languages.unlink(documentId)
              : await languages.link(documentId, text(json!.otherId, 128));
        respondJson(res, 200, { documents });
      },
    },
    {
      path: "/api/document-spaces/inspect",
      method: "POST",
      guards: [parseJson()],
      handler: async ({ res, json }) => respondJson(res, 200, await queries.inspectSource(text(json!.path, 4096))),
    },
    {
      path: documentSpaceBodies.importSource.path,
      method: documentSpaceBodies.importSource.method,
      guards: [parseJson(documentSpaceBodies.importSource.maximum)],
      handler: async ({ res, json }) => {
        respondJson(res, 200, await commands.importSource(text(json![documentSpaceBodies.importSource.key], 128)));
      },
    },
    {
      path: "/api/document-spaces",
      method: ["GET", "POST"],
      guards: [parseJson(undefined, "POST")],
      handler: async ({ req, res, url, json }) => {
        if (req.method === "GET")
          return respondJson(res, 200, {
            spaces: await queries.listSpaces(text(url.searchParams.get("project"), 128)),
          });
        respondJson(res, 201, { space: await commands.createSpace(json!) });
      },
    },
    {
      path: "/api/documents/revisions",
      method: "GET",
      handler: async ({ res, url }) => {
        const documentId = id(url);
        respondJson(
          res,
          200,
          await queries.history(
            documentId,
            url.searchParams.has("revision") ? url.searchParams.get("revision") : undefined,
          ),
        );
      },
    },
    {
      path: "/api/documents/detail",
      method: ["GET", "PUT"],
      guards: [requireId, parseJson(6 * 1024 * 1024, "PUT")],
      handler: async ({ req, res, url, json }) => {
        const documentId = id(url);
        if (req.method === "GET") return respondReadJson(req, res, 200, await queries.detail(documentId));
        respondJson(res, 200, await commands.saveDocument(documentId, json!));
      },
    },
    {
      path: "/api/documents",
      method: ["GET", "POST"],
      guards: [parseJson(6 * 1024 * 1024, "POST")],
      handler: async ({ req, res, url, json }) => {
        if (req.method === "GET")
          return respondJson(
            res,
            200,
            await queries.listDocuments(
              text(url.searchParams.get("space"), 128),
              url.searchParams.get("search") || "",
              Number(url.searchParams.get("offset") || 0),
            ),
          );
        respondJson(res, 201, await commands.createDocument(json!));
      },
    },
  ]);
}
