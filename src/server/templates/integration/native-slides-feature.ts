import type { MetadataStore } from "../../../shared/async-value.js";
import { NativeSlidesContent } from "../../slides/templates/content.js";
import type { NativeSlidesRegistry } from "../../slides/templates/ports.js";
import { NativeSlidesService, type NativeSlidesServicePort } from "../../slides/templates/service.js";
import { SqliteNativeSlides, openNativeSlidesDatabase } from "../../slides/storage/registry.js";
import { ownedStagedSources } from "../../packages/ownership/staged.js";
import { nativeSlidesRoutes } from "./native-slides-routes.js";
import {
  createNativeTemplateFeature,
  type NativeTemplateFeature,
  type NativeTemplateOptions,
} from "./native-template-feature.js";

type Registry = MetadataStore<NativeSlidesRegistry>;
type NativeOptions = NativeTemplateOptions<Registry>;

export function createNativeSlidesTemplates(
  options: NativeOptions & { persistence: NonNullable<NativeOptions["persistence"]> },
): NativeTemplateFeature<NativeSlidesServicePort>;
export function createNativeSlidesTemplates(
  options: NativeOptions & { persistence?: undefined },
): NativeTemplateFeature<NativeSlidesService>;
export function createNativeSlidesTemplates(options: NativeOptions): NativeTemplateFeature<NativeSlidesServicePort>;
export function createNativeSlidesTemplates(options: NativeOptions) {
  return createNativeTemplateFeature<Registry, NativeSlidesServicePort>(options, {
    directory: "native-slides",
    diagnostic: "native-slides",
    openDatabase: openNativeSlidesDatabase,
    sqliteRegistry: (db) => new SqliteNativeSlides(db),
    service: (registry, sources, { sourceReader, sourceConsumer }) =>
      new NativeSlidesService(
        registry,
        new NativeSlidesContent(ownedStagedSources(sources.templates, sources.ingestion)),
        sourceReader,
        sourceConsumer,
      ),
    routes: nativeSlidesRoutes,
  });
}
