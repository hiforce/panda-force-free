import { createHash } from "node:crypto";
import { basename } from "node:path";
import { CliError, cliGrantAllowsProject, cliId, cliObject, cliText } from "../../../shared/cli/contracts.js";
import { CREATIVE_ASSET_KINDS, CREATIVE_ASSET_LIMITS } from "../../../shared/creative/assets.js";
import type { FileCreativeAssetReader } from "../../creative/assets/reader.js";
import type { FileCreativeAssets } from "../../creative/assets/service.js";
import type { FileDocumentSpaces } from "../../documents/files/spaces/service.js";
import { readSourceBytes } from "../../documents/ingestion/files.js";
import type { DocumentSourceReader } from "../../documents/source-reader.js";
import type { CliApplicationHandler } from "../commands.js";
import { cliCreativeAssetId } from "./uploads.js";

export function cliIngestion(options: {
  access(owner: string, project: string, write: boolean): Promise<void>;
  documents(owner: string, project: string): Promise<Pick<FileDocumentSpaces, "get">>;
  assets(owner: string, project: string): Promise<Pick<FileCreativeAssets, "save" | "copyFrom">>;
  originals(owner: string, project: string): FileCreativeAssetReader;
  sources: Pick<DocumentSourceReader, "root">;
}): CliApplicationHandler {
  return async (grant, args, signal) => {
    const project = cliId(args.project),
      id = cliCreativeAssetId(args.id),
      operationId = cliId(args.requestId);
    await options.access(grant.owner, project, true);
    const { owner } = grant;
    const value = cliObject(args.payload, [
      "sourceProject",
      "asset",
      "version",
      "connection",
      "connectionVersion",
      "path",
      "sha256",
      "kind",
      "title",
      "locale",
    ]);
    signal.throwIfAborted();
    const writer = await options.assets(owner, project);
    let saved;
    if (value.asset !== undefined) {
      const copy = cliObject(value, ["sourceProject", "asset", "version"]);
      const source = copy.sourceProject === undefined ? project : cliId(copy.sourceProject);
      if (!cliGrantAllowsProject(grant, source) || !grant.capabilities.includes("content:read"))
        throw new CliError("forbidden", 403);
      await options.access(owner, source, false);
      saved = await writer.copyFrom(
        options.originals(owner, source),
        owner,
        { project: source, id: cliCreativeAssetId(copy.asset), version: cliText(copy.version, 64) },
        project,
        id,
        operationId,
        signal,
      );
    } else {
      const input = cliObject(value, ["connection", "connectionVersion", "path", "sha256", "kind", "title", "locale"]);
      if (!grant.capabilities.includes("content:read")) throw new CliError("forbidden", 403);
      const kind = CREATIVE_ASSET_KINDS.find((item) => item === input.kind);
      const path = cliText(input.path, 4096);
      if (!kind || /[:%\\]/.test(path) || path.split("/").some((part) => !part || part.startsWith(".")))
        throw new CliError("invalidInput");
      const hash = cliText(input.sha256, 64);
      if (!/^[a-f0-9]{64}$/.test(hash) || !Number.isSafeInteger(input.connectionVersion))
        throw new CliError("invalidInput");
      const connection = cliId(input.connection);
      const spaces = await options.documents(owner, project);
      const { space } = await spaces.get(project, connection);
      if (space.sourceMode !== "external" || space.version !== input.connectionVersion)
        throw new CliError("conflict", 409);
      const root = await options.sources.root(space.sourceRoot);
      const bytes = await readSourceBytes(
        root,
        path,
        kind === "web" ? CREATIVE_ASSET_LIMITS.htmlBytes : CREATIVE_ASSET_LIMITS.sourceBytes,
        true,
      );
      if (createHash("sha256").update(bytes).digest("hex") !== hash) throw new CliError("conflict", 409);
      const verify = async () => {
        await options.access(owner, project, true);
        const current = (await spaces.get(project, connection)).space;
        if (current.version !== space.version || current.sourceRoot !== space.sourceRoot)
          throw new CliError("conflict", 409);
        signal.throwIfAborted();
      };
      await verify();
      saved = await writer.save(
        owner,
        project,
        {
          id,
          operationId,
          expectedVersion: null,
          kind,
          bytes,
          name: basename(path),
          title: cliText(input.title, 800),
          locale: cliText(input.locale, 35),
        },
        signal,
        () => options.access(owner, project, true),
      );
    }
    const { version, source, title, kind } = saved.asset;
    return { artifact: { id, version, source, title, kind, project }, operationId };
  };
}
