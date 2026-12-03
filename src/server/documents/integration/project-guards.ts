import { mapMetadata, metadataFailure } from "../../../shared/async-value.js";
import { errorStatus } from "../../../shared/errors.js";
import { DocumentError } from "../errors.js";

/** Translate catalog errors while preserving the adapter's return type. */
export function documentProjectGuard<P, ReadContext = undefined>(read: (id: string, context?: ReadContext) => P) {
  return (id: string, context?: ReadContext) =>
    metadataFailure(
      () => read(id, context),
      (error) => {
        if (errorStatus(error) === 404) throw new DocumentError("notFound", 404);
        throw error;
      },
    );
}

/** Keep synchronous SQLite callers synchronous while native database adapters remain awaitable. */
export function documentProjectGuards<P, ReadContext = undefined>(
  read: (id: string, context?: ReadContext) => P | Promise<P>,
  files: (id: string, context?: ReadContext) => boolean | Promise<boolean>,
) {
  const requireProject = documentProjectGuard(read);
  const requireStorage = (id: string, expected: boolean, context?: ReadContext) =>
    mapMetadata(requireProject(id, context), (project) =>
      mapMetadata(files(id, context), (usesFiles) => {
        if (usesFiles !== expected) throw new DocumentError("notFound", 404);
        return project;
      }),
    );
  return {
    requireProject,
    requireFileProject: (id: string, context?: ReadContext) => requireStorage(id, true, context),
    requireLegacyProject: (id: string, context?: ReadContext) => requireStorage(id, false, context),
  };
}
