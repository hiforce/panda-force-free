import { join } from "node:path";
import { harnessEditorialModels } from "../editorial/integration/harness.js";
import { createMySQLEditorialFeature } from "../editorial/integration/mysql-feature.js";
import { mysqlDocumentEditorialSources } from "../editorial/integration/mysql-document-source.js";
import { routeAsyncEditorialSources } from "../editorial/integration/async-source-routing.js";
import { createEditorialFeature } from "../editorial/integration/feature.js";
import { documentEditorialSources } from "../editorial/integration/document-source.js";
import { fileDocumentEditorialSources } from "../editorial/integration/file-document-source.js";
import { routeEditorialSources } from "../editorial/integration/source-routing.js";
import { editorialModelSettings } from "../editorial/integration/model-config.js";
import { EditorialRepository } from "../editorial/repository.js";
import { EditorialJobRepository } from "../editorial/jobs/repository.js";
import { editorialStoreFactory } from "./database/editorial-stores.js";
import type { ApplicationRuntimePort } from "../engines/application-tools/runtime-port.js";
import type { ApplicationConfig } from "./types.js";
import type { ApplicationProjects } from "./projects.js";
import type { ApplicationDocuments } from "./documents.js";

/** Each editorial adapter is bound to the pool or connection selected by the application. */
export function createApplicationEditorial(
  config: ApplicationConfig,
  projects: ApplicationProjects,
  documents: ApplicationDocuments,
  runtimePort?: () => ApplicationRuntimePort,
) {
  const { backend, fileDocuments, requireFileDocumentProject } = documents;
  const runtimeEditorial = runtimePort
    ? harnessEditorialModels(
        {
          catalog: (...args) => runtimePort().catalog(...args),
          discover: (...args) => runtimePort().discover(...args),
          resolve: (...args) => runtimePort().resolve(...args),
          engine: (...args) => runtimePort().engine(...args),
        },
        {
          connection: { mode: "isolated" },
          scratchRoot: join(config.stateRoot, "editorial", "runtime"),
          version: config.version,
          engineId: config.engineId,
          purpose: "editorial",
        },
      )
    : undefined;
  const fileEditorialOptions = {
    queries: fileDocuments.queries,
    changes: fileDocuments.changes,
    requireProject: requireFileDocumentProject,
  };
  const editorialOptions = () => ({ ...editorialModelSettings(config.stateRoot), runtimes: runtimeEditorial });
  if (backend.driver === "sqlite") {
    const db = backend.feature.persistence;
    const sources = routeEditorialSources(
      documentEditorialSources(backend.feature.service, db),
      fileDocumentEditorialSources(fileEditorialOptions, "sync"),
    );
    const options = editorialOptions();
    return createEditorialFeature(
      { proposals: new EditorialRepository(db), jobs: new EditorialJobRepository(db) },
      sources,
      options,
    );
  }
  if (projects.driver !== "mysql") throw new Error("Document persistence selection is inconsistent");
  const options = editorialOptions();
  const { session, ...repositories } = editorialStoreFactory.create(projects.sql);
  return createMySQLEditorialFeature(
    repositories,
    routeAsyncEditorialSources(
      mysqlDocumentEditorialSources(backend.feature.service, backend.feature.storage.session, session),
      fileDocumentEditorialSources(
        {
          ...fileEditorialOptions,
          requireProject: (id) => session.readConnection((reader) => requireFileDocumentProject(id, reader)),
        },
        "async",
      ),
    ),
    options,
  );
}
