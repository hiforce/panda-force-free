import { createHash } from "node:crypto";
import { encodeSkillBundle } from "../../skills/storage/codec.js";
import type { PortableTemplateInspectionPort } from "../../templates/portable/inspection.js";
import { CliError, cliId, cliObject, cliText } from "../../../shared/cli/contracts.js";
import type { CliUploadKind, CliExportKind } from "../../../shared/cli/transfers.js";
import { CREATIVE_ASSET_KINDS } from "../../../shared/creative/assets.js";
import type { FileCreativeAssets } from "../../creative/assets/service.js";
import { creativeAssetId } from "../../creative/assets/codec.js";
import { ProjectContentError } from "../../project-content/errors.js";
import type { SkillCatalog } from "../../skills/catalog/service.js";
import { readSkillUploadBytes } from "../../skills/integration/upload.js";
import type { PortableTemplateInstallation } from "../../templates/portable/installation.js";
import { PortableTemplateSource } from "../../templates/portable/source.js";

export function cliCreativeAssetId(value: unknown) {
  try {
    return creativeAssetId(value);
  } catch (error) {
    if (error instanceof ProjectContentError) throw new CliError("invalidInput");
    throw error;
  }
}

export function cliUploadCommands(options: {
  authorize(owner: string, project: string, administrative: boolean): Promise<void>;
  assets(owner: string, project: string): Promise<Pick<FileCreativeAssets, "save">>;
  skills: Pick<SkillCatalog, "review" | "install">;
  templates: Pick<PortableTemplateInstallation, "review" | "install">;
}) {
  return async (
    owner: string,
    project: string,
    command: CliUploadKind,
    value: unknown,
    bytes: Uint8Array,
    signal: AbortSignal,
  ) => {
    await options.authorize(owner, project, command !== "asset");
    signal.throwIfAborted();
    if (command === "asset") {
      const metadata = cliObject(value, ["id", "operationId", "expectedVersion", "kind", "title", "locale", "name"]);
      const kind = CREATIVE_ASSET_KINDS.find((item) => item === metadata.kind);
      if (!kind) throw new CliError("invalidInput");
      const service = await options.assets(owner, project);
      const input = {
        id: cliCreativeAssetId(metadata.id),
        operationId: cliId(metadata.operationId),
        kind,
        bytes,
        expectedVersion: metadata.expectedVersion == null ? null : cliText(metadata.expectedVersion, 64),
        title: cliText(metadata.title, 800),
        locale: cliText(metadata.locale, 35),
        name: cliText(metadata.name, 512),
      };
      let pending: ReturnType<FileCreativeAssets["save"]>;
      try {
        pending = service.save(owner, project, input, signal);
      } catch (error) {
        if (error instanceof ProjectContentError) throw new CliError("invalidInput");
        throw error;
      }
      const result = await pending;
      const { id, version, source, title } = result.asset;
      return { artifact: { id, version, source, title, kind, project } };
    }
    const review = command.endsWith("-review");
    const metadata = cliObject(value, ["name", review ? "selected" : "approval"]);
    if (!review && metadata.approval === undefined) throw new CliError("invalidInput");
    if (command === "skill-review" || command === "skill-install") {
      const { pack, origin } = await readSkillUploadBytes(bytes, metadata.name);
      signal.throwIfAborted();
      if (review)
        return {
          review: await options.skills.review(
            pack,
            origin,
            metadata.selected ?? pack.manifest.skills.map(({ id }) => id),
          ),
        };
      const { id, version, digest } = await options.skills.install(pack, origin, metadata.approval, owner);
      return { package: { id, version, digest } };
    }
    const template = await PortableTemplateSource.read(bytes, metadata.name);
    signal.throwIfAborted();
    if (review) return { review: await options.templates.review(template, metadata.selected) };
    const { receipt } = await options.templates.install(template, metadata.approval, owner);
    return { receipt };
  };
}

export function cliExportBundles(options: {
  authorize(owner: string): Promise<void>;
  skills: Pick<SkillCatalog, "export">;
  templates: Pick<PortableTemplateInspectionPort, "export">;
}) {
  return async (
    owner: string,
    kind: CliExportKind,
    id: string,
    version: string,
    digest: string,
    signal: AbortSignal,
  ) => {
    await options.authorize(owner);
    signal.throwIfAborted();
    if (!/^[a-f0-9]{64}$/.test(digest)) throw new CliError("invalidInput");
    let source;
    if (kind === "skill") {
      const pack = await options.skills.export(id, version);
      if (pack.digest !== digest) throw new CliError("conflict", 409);
      source = encodeSkillBundle(pack);
    } else source = await options.templates.export(id, version, digest);
    signal.throwIfAborted();
    const bytes = Buffer.from(source);
    return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
  };
}
