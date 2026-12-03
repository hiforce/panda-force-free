import type { MetadataStore } from "../../../shared/async-value.js";
import type { NativeThemeRegistry } from "../native/ports.js";
import { NativeThemeService, type NativeThemeServicePort } from "../native/service.js";
import { openNativeThemeDatabase } from "../storage/native-database.js";
import { SqliteNativeThemes } from "../storage/native-registry.js";
import { ownedNativeSources } from "./native-sources.js";
import { nativeThemeRoutes } from "./native-routes.js";
import {
  createNativeTemplateFeature,
  type NativeTemplateFeature,
  type NativeTemplateOptions,
} from "./native-template-feature.js";

type Registry = MetadataStore<NativeThemeRegistry>;
type NativeOptions = NativeTemplateOptions<Registry>;

export function createNativeThemes(
  options: NativeOptions & { persistence: NonNullable<NativeOptions["persistence"]> },
): NativeTemplateFeature<NativeThemeServicePort>;
export function createNativeThemes(
  options: NativeOptions & { persistence?: undefined },
): NativeTemplateFeature<NativeThemeService>;
export function createNativeThemes(options: NativeOptions): NativeTemplateFeature<NativeThemeServicePort>;
export function createNativeThemes(options: NativeOptions) {
  return createNativeTemplateFeature<Registry, NativeThemeServicePort>(options, {
    directory: "native",
    diagnostic: "native-theme",
    openDatabase: openNativeThemeDatabase,
    sqliteRegistry: (db) => new SqliteNativeThemes(db),
    service: (registry, sources, { sourceReader, sourceConsumer }) =>
      new NativeThemeService(
        registry,
        ownedNativeSources(sources.templates, sources.ingestion),
        sourceReader,
        sourceConsumer,
      ),
    routes: nativeThemeRoutes,
  });
}
