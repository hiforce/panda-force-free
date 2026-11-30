import { createHash } from "node:crypto";
import { CliError, cliId, cliObject } from "../../../shared/cli/contracts.js";
import type { FileDocumentEditor } from "../../documents/files/editor.js";
import type { FileDocumentNavigation } from "../../documents/files/navigation/service.js";
import type { FileDocumentQueries } from "../../documents/files/queries.js";
import type { FileDocumentSpaces } from "../../documents/files/spaces/service.js";
import type { CliApplicationHandler, CliContentCommands } from "../commands.js";

type CliDocuments = {
  navigation: Pick<FileDocumentNavigation, "create">;
  queries: Pick<FileDocumentQueries, "revision" | "editor">;
  editor: Pick<FileDocumentEditor, "autosave" | "save">;
  spaces: Pick<FileDocumentSpaces, "list" | "get">;
};

export function cliDocumentCommands(options: {
  authorize(owner: string, project: string, write: boolean): Promise<void>;
  documents(owner: string, project: string, write: boolean): Promise<CliDocuments>;
}): NonNullable<CliContentCommands["application"]> {
  const scoped =
    (
      write: boolean,
      run: (documents: CliDocuments, owner: string, project: string, args: Record<string, unknown>) => Promise<unknown>,
    ): CliApplicationHandler =>
    async ({ owner }, args, signal) => {
      const project = cliId(args.project);
      await options.authorize(owner, project, write);
      signal.throwIfAborted();
      const documents = await options.documents(owner, project, write);
      signal.throwIfAborted();
      return run(documents, owner, project, args);
    };
  return {
    "sources.connections.list": scoped(false, async (documents, _owner, project) => ({
      connections: (await documents.spaces.list(project))
        .filter(({ sourceMode }) => sourceMode === "external")
        .map(({ id, code, name, engine, locale, version }) => ({ id, code, name, engine, locale, version })),
    })),
    "sources.connections.read": scoped(false, async (documents, _owner, project, args) => {
      const { space, profile } = await documents.spaces.get(project, cliId(args.id));
      if (space.sourceMode !== "external") throw new CliError("notFound", 404);
      const { id, code, name, engine, locale, version } = space;
      return { connection: { id, code, name, engine, locale, version, configured: profile !== null } };
    }),
    "documents.create": scoped(true, async (documents, owner, project, args) => {
      const payload = cliObject(args.payload, ["title", "locale", "treeVersion", "parentId", "body"]);
      const id = cliId(args.requestId);
      if (args.space !== undefined) {
        const space = cliId(args.space);
        const current = (await documents.spaces.get(project, space)).space;
        if (current.code !== "__documents__") throw new CliError("notFound", 404);
      }
      const result = await documents.navigation.create(owner, { ...payload, id, projectId: project });
      const document = result.tree.nodes.find(({ documentId }) => documentId === result.operation.documentId)?.document;
      if (!document) return { operation: result.operation };
      const { draft } = await documents.queries.editor(project, document.id);
      return { operation: result.operation, document, draft };
    }),
    "documents.update": scoped(true, async (documents, owner, project, args) => {
      const payload = cliObject(args.payload, ["version", "baseRevisionId", "working"]);
      const draft = await documents.editor.autosave(owner, project, cliId(args.id), {
        ...payload,
        operationId: cliId(args.requestId),
      });
      return { draft };
    }),
    "documents.save": scoped(true, async (documents, owner, project, args) => {
      const payload = cliObject(args.payload, ["revisionId", "draftVersion"]);
      const saved = await documents.editor.save(owner, project, cliId(args.id), {
        ...payload,
        operationId: cliId(args.requestId),
      });
      return { saved };
    }),
    "documents.export": scoped(false, async (documents, _owner, project, args) => {
      if (args.format !== "markdown" && args.format !== "json") throw new CliError("invalidInput");
      const revision = await documents.queries.revision(project, cliId(args.id), cliId(args.sourceVersion));
      const content = args.format === "markdown" ? revision.content : JSON.stringify(revision.body);
      const bytes = Buffer.byteLength(content, "utf8");
      if (bytes > 1024 * 1024) throw new CliError("limit", 413);
      return {
        artifact: {
          id: revision.id,
          documentId: revision.documentId,
          format: args.format,
          content,
          bytes,
          sha256: createHash("sha256").update(content).digest("hex"),
        },
      };
    }),
  };
}
