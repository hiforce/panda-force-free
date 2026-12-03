import { HarnessError } from "../../../shared/harness/contracts.js";
import { DocumentError } from "../../documents/errors.js";
import { KnowledgeTaskError } from "../../knowledge/tasks/contracts.js";
import { KnowledgeError } from "../../../shared/knowledge/contracts.js";
import { SearchError } from "../../../shared/search/contracts.js";
import { CliError } from "../../../shared/cli/contracts.js";
import { ContentAccessError } from "../../content-access/contracts.js";
import { ProjectError } from "../../projects/catalog-values.js";
import { BotError } from "../../../shared/bots/contracts.js";
import { CreationError } from "../../creation/contracts.js";
import { TemplateCatalogError } from "../../templates/errors.js";
import { DeliveryError } from "../../delivery/errors.js";
import { SkillRegistryError } from "../../skills/errors.js";
import { PortableRegistryError } from "../../templates/portable/errors.js";
import { AccountError } from "../../auth/users/contracts.js";
import { SiteBuildError } from "../../builds/errors.js";

/** Browser registration and registered commands expose the same stable content-authorization errors. */
export function cliContentError(error: unknown): unknown {
  if (error instanceof CliError) return error;
  if (error instanceof ContentAccessError)
    return new CliError(
      error.code,
      { forbidden: 403, notFound: 404, conflict: 409, invalidInput: 400, unavailable: 503 }[error.code],
    );
  if (error instanceof SkillRegistryError || error instanceof PortableRegistryError) {
    if (["notInstalled", "notFound", "draftNotFound"].includes(error.code)) return new CliError("notFound", 404);
    if (
      [
        "registryConflict",
        "reviewChanged",
        "immutableVersion",
        "operationConflict",
        "draftConflict",
        "skillDisabled",
        "templateDisabled",
      ].includes(error.code)
    )
      return new CliError("conflict", 409);
    if (error.code === "approvalRequired") return new CliError("forbidden", 403);
    if (error.code === "storageFull") return new CliError("limit", 413);
    if (error.code !== "unavailable") return new CliError("invalidInput");
    return new CliError("unavailable", 503);
  }
  if (error instanceof CreationError) {
    if (error.code === "notFound") return new CliError("notFound", 404);
    if (error.code === "conflict" || error.code === "updateClosed") return new CliError("conflict", 409);
    if (error.code === "invalidInput") return new CliError("invalidInput", 400);
    return new CliError("unavailable", 503);
  }
  if (error instanceof TemplateCatalogError) {
    if (error.code === "catalogChanged") return new CliError("indexChanged", 409);
    if (error.code === "invalidQuery") return new CliError("invalidInput", 400);
    return new CliError("unavailable", 503);
  }
  if (error instanceof SearchError && ["configuration", "notReady", "indexChanged"].includes(error.code))
    return new CliError(error.code as "configuration" | "notReady" | "indexChanged", error.status);
  if (
    error instanceof AccountError ||
    error instanceof DocumentError ||
    error instanceof BotError ||
    error instanceof DeliveryError ||
    error instanceof SiteBuildError ||
    error instanceof HarnessError ||
    error instanceof KnowledgeTaskError ||
    error instanceof KnowledgeError ||
    error instanceof ProjectError ||
    error instanceof SearchError
  )
    return new CliError(
      error.status === 403
        ? "forbidden"
        : error.status === 404
          ? "notFound"
          : error.status === 409
            ? "conflict"
            : error.status === 429 || error.status === 413
              ? "limit"
              : error.status === 400
                ? "invalidInput"
                : "unavailable",
      error.status,
    );
  return error;
}
