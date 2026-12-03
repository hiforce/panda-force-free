import { isAbsolute, join, resolve } from "node:path";
import { localAuthPaths } from "../../../auth/paths.js";
import { databaseConfiguration, type ApplicationDatabaseConfig } from "../../../database/config.js";
import { pandaEnvironment } from "../../../environment.js";
import { databaseIdentifier } from "../management/state.js";
import { botMigration } from "./bot-contributor.js";
import type { MigrationUnitContributor } from "./contributor.js";
import {
  migrationUnitsFingerprint,
  type ApplicationMigrationManifest,
  type ApplicationMigrationUnit,
} from "./coordinator.js";
import { applicationCreationSource, creationMigrationUnit, prepareCreationMigration } from "./creation-contributor.js";
import { documentMigration } from "./document-contributors.js";
import {
  nativeSamplesMigration,
  packageSourceMigrations,
  pluginAndTemplateMigrations,
  templatePreviewsMigration,
} from "./extension-contributors.js";
import { assertExplicitSource, createFrozenMigrationCapture, type LegacySQLiteSource } from "./frozen-capture.js";
import {
  identityMigration,
  identityMigrationUnit,
  prepareSettingsMigration,
  settingsMigrationUnit,
} from "./identity-settings-contributors.js";
import { cliMigration, gadgetMigration, harnessMigration } from "./runtime-contributors.js";
import { searchMigrationContributors } from "./search-contributors.js";
import { skillMigrationContributors } from "./skill-contributors.js";
import { legacySourceBinding, type LegacySQLiteSourcePaths } from "./source-paths.js";

export type { LegacySQLiteSourcePaths } from "./source-paths.js";
export interface LegacySQLiteMigrationSourceOptions {
  stateRoot: string;
  operationId: string;
  current: ApplicationDatabaseConfig;
  target: Extract<ApplicationDatabaseConfig, { driver: "mysql" }>;
  env?: NodeJS.ProcessEnv;
  projectVisibilityPath?: string;
  paths?: LegacySQLiteSourcePaths;
}
type Contributor = MigrationUnitContributor<keyof LegacySQLiteSourcePaths>;

function contributedUnits({ source, units }: Contributor): ApplicationMigrationUnit[] {
  return units.map((unit) => ({ ...unit, source }));
}

/** Compile frozen SQLite sources only. Native-to-native export is a separate unsupported operation. */
export async function createLegacySQLiteMigrationSources(options: LegacySQLiteMigrationSourceOptions) {
  if (databaseConfiguration(options.current).driver !== "sqlite") throw Error("unsupportedMigrationSource");
  const target = databaseConfiguration(options.target);
  if (target.driver !== "mysql" || !isAbsolute(options.stateRoot) || !databaseIdentifier(options.operationId))
    throw Error("invalidMigrationConfiguration");
  const stateRoot = resolve(options.stateRoot),
    env = pandaEnvironment({ ...(options.env ?? process.env), PANDA_FORCE_HOME: stateRoot }),
    bind = legacySourceBinding(options.paths ?? {});
  const identity = identityMigration(stateRoot, localAuthPaths(env), bind);
  const bot = await botMigration(stateRoot, env, target);
  const document = documentMigration(stateRoot, bind);
  const contributedSource = ({ source, override, path, initialize }: Contributor): LegacySQLiteSource => ({
    id: source,
    ...bind(override, join(stateRoot, ...path)),
    initialize,
  });
  // Capture and copy have different dependency orders. Both are part of the v1 recovery contract.
  const sources = [
    ...document.sources,
    ...[
      ...skillMigrationContributors,
      harnessMigration,
      gadgetMigration,
      cliMigration,
      ...pluginAndTemplateMigrations,
      ...packageSourceMigrations,
      nativeSamplesMigration,
      templatePreviewsMigration,
    ].map(contributedSource),
    applicationCreationSource(stateRoot, bind),
    ...searchMigrationContributors.map(contributedSource),
    ...bot.sources(bind),
  ];
  const units: readonly ApplicationMigrationUnit[] = [
    identityMigrationUnit,
    ...document.catalog,
    ...[
      ...skillMigrationContributors,
      gadgetMigration,
      harnessMigration,
      ...pluginAndTemplateMigrations,
      templatePreviewsMigration,
      ...packageSourceMigrations,
    ].flatMap(contributedUnits),
    document.siteBuilds,
    ...contributedUnits(nativeSamplesMigration),
    creationMigrationUnit,
    ...document.publishing,
    ...searchMigrationContributors.flatMap(contributedUnits),
    ...contributedUnits(cliMigration),
    settingsMigrationUnit,
    ...bot.units,
  ].map((unit) => ({ ...unit, targetTables: [...unit.targetTables] }));
  async function prepare(directory: string): Promise<ApplicationMigrationManifest> {
    await bot.preflight();
    for (const source of sources) await assertExplicitSource(source);
    await identity.preflightRevocations();
    const capture = await createFrozenMigrationCapture(directory);
    for (const source of sources) await capture.capture(source);
    await document.prepareDelivery(capture);
    await prepareCreationMigration(stateRoot, capture);
    await identity.prepare(capture);
    await prepareSettingsMigration(capture, env, options.projectVisibilityPath);
    return {
      schema: 1,
      operationId: options.operationId,
      sources: await capture.verify(),
      preservedModules: [...bot.preservedModules],
      unitsFingerprint: migrationUnitsFingerprint(units),
    };
  }
  return {
    units,
    prepare,
    bot: { target: bot.summary, assertCurrent: bot.preflight },
    preservedModules: bot.preservedModules as readonly string[],
    verifyPreservedModules: bot.verifyPreservedModules,
  };
}
