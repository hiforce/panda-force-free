import { openNativeSampleDatabase } from "../../../builds/native/database.js";
import { nativeSamplesMigrationTables, migrateNativeSamplesSnapshot } from "../../../builds/native/migrate.js";
import { openSourceStageDatabase } from "../../../packages/staging/database.js";
import {
  packageSourcesMigrationTables,
  nativeSlidesSourcesMigrationTables,
  nativeThemeSourcesMigrationTables,
  migratePackageSourcesSnapshot,
  migrateNativeThemeSourcesSnapshot,
  migrateNativeSlidesSourcesSnapshot,
} from "../../../packages/staging/migrate.js";
import { openPluginDatabase } from "../../../plugins/storage/database.js";
import { pluginsMigrationTables, migratePluginsSnapshot } from "../../../plugins/storage/migrate.js";
import { openNativeSlidesDatabase } from "../../../slides/storage/registry.js";
import { nativeSlidesMigrationTables, migrateNativeSlidesSnapshot } from "../../../slides/storage/migrate.js";
import { TemplatePreviewRepository } from "../../../template-previews/repository.js";
import {
  templatePreviewsMigrationTables,
  migrateTemplatePreviewsSnapshot,
} from "../../../template-previews/migrate.js";
import { openPortableTemplateDatabase } from "../../../templates/storage/database.js";
import {
  portableTemplatesMigrationTables,
  migratePortableTemplatesSnapshot,
} from "../../../templates/storage/migrate.js";
import { openNativeThemeDatabase } from "../../../templates/storage/native-database.js";
import { nativeThemesMigrationTables, migrateNativeThemesSnapshot } from "../../../templates/storage/native-migrate.js";
import { sqliteMigrationContributor } from "./contributor.js";

export const pluginAndTemplateMigrations = [
  sqliteMigrationContributor({
    source: "plugins",
    override: "plugins",
    path: ["data", "plugins.sqlite"],
    initialize: (path) => openPluginDatabase(path).close(),
    tables: pluginsMigrationTables,
    copy: migratePluginsSnapshot,
  }),
  sqliteMigrationContributor({
    source: "portable-templates",
    override: "portableTemplates",
    path: ["templates", "registry.sqlite"],
    initialize: (path) => openPortableTemplateDatabase(path).close(),
    module: "templates",
    tables: portableTemplatesMigrationTables,
    copy: migratePortableTemplatesSnapshot,
  }),
  sqliteMigrationContributor({
    source: "native-themes",
    override: "nativeThemes",
    path: ["templates", "native", "registry.sqlite"],
    initialize: (path) => openNativeThemeDatabase(path).close(),
    module: "templates",
    tables: nativeThemesMigrationTables,
    copy: migrateNativeThemesSnapshot,
  }),
  sqliteMigrationContributor({
    source: "native-slides",
    override: "nativeSlides",
    path: ["templates", "native-slides", "registry.sqlite"],
    initialize: (path) => openNativeSlidesDatabase(path).close(),
    module: "templates",
    tables: nativeSlidesMigrationTables,
    copy: migrateNativeSlidesSnapshot,
  }),
] as const;

const initializeSourceStages = (path: string) => openSourceStageDatabase(path).close();

export const packageSourceMigrations = [
  sqliteMigrationContributor({
    source: "package-sources",
    override: "packageSources",
    path: ["package-sources", "stages.sqlite"],
    initialize: initializeSourceStages,
    tables: packageSourcesMigrationTables,
    copy: migratePackageSourcesSnapshot,
  }),
  sqliteMigrationContributor({
    source: "native-theme-sources",
    override: "nativeThemeSources",
    path: ["templates", "native", "sources", "stages.sqlite"],
    initialize: initializeSourceStages,
    module: "package-sources",
    tables: nativeThemeSourcesMigrationTables,
    copy: migrateNativeThemeSourcesSnapshot,
  }),
  sqliteMigrationContributor({
    source: "native-slides-sources",
    override: "nativeSlidesSources",
    path: ["templates", "native-slides", "sources", "stages.sqlite"],
    initialize: initializeSourceStages,
    module: "package-sources",
    tables: nativeSlidesSourcesMigrationTables,
    copy: migrateNativeSlidesSourcesSnapshot,
  }),
] as const;

export const nativeSamplesMigration = sqliteMigrationContributor({
  source: "native-samples",
  override: "nativeSamples",
  path: ["templates", "native", "samples", "runs.sqlite"],
  initialize: (path) => openNativeSampleDatabase(path).close(),
  module: "builds",
  tables: nativeSamplesMigrationTables,
  copy: migrateNativeSamplesSnapshot,
});

export const templatePreviewsMigration = sqliteMigrationContributor({
  source: "template-previews",
  override: "templatePreviews",
  path: ["templates", "previews", "jobs.sqlite"],
  initialize: (path) => new TemplatePreviewRepository(path).close(),
  module: "templates",
  tables: templatePreviewsMigrationTables,
  copy: migrateTemplatePreviewsSnapshot,
});
