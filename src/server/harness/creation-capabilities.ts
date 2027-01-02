import { modelCapabilities, supportsMedia } from "../../ai-core/index.js";
import { supportsImageInput } from "../../shared/harness/capabilities.js";
import { modelPolicy } from "./model-capabilities.js";
import type { HarnessCreationCapabilities } from "../../shared/creation/media-executors.js";
import type {
  HarnessCreationDescriptor,
  HarnessProtocol,
  HarnessProviderDescriptor,
  HarnessRuntimeView,
} from "../../shared/harness/contracts.js";
import { installedHarnessType } from "../plugins/harness-types.js";
import directory from "./creation-capabilities.json";

type CreationEntry = HarnessCreationDescriptor & { protocol: HarnessProtocol };

// Prototype-free Map lookup so valid Harness kind identifiers like "constructor" never match inherited properties.
const reviewedHarnesses: ReadonlyMap<string, CreationEntry> = new Map(
  Object.entries(directory.harnesses) as Array<[string, CreationEntry]>,
);

function resolveCreationEntry(
  runtime: Pick<HarnessRuntimeView, "kind">,
  descriptor?: Pick<HarnessProviderDescriptor, "protocol" | "creation">,
): CreationEntry | undefined {
  if (descriptor) {
    // Explicit creation declarations on the active descriptor are authoritative and override legacy fallback entries.
    if (descriptor.creation) return { protocol: descriptor.protocol, ...descriptor.creation };
    return reviewedHarnesses.get(runtime.kind);
  }
  try {
    const installed = installedHarnessType(runtime.kind);
    if (installed.creation) return { protocol: installed.protocol, ...installed.creation };
  } catch {}
  return reviewedHarnesses.get(runtime.kind);
}

export async function harnessCreationCapabilities(
  runtime: HarnessRuntimeView,
  probe?: () => Promise<boolean | string>,
  model?: string,
  descriptor?: Pick<HarnessProviderDescriptor, "protocol" | "creation">,
): Promise<HarnessCreationCapabilities> {
  const entry = resolveCreationEntry(runtime, descriptor);
  if (!entry) {
    return {
      catalogVersion: directory.version,
      reviewedOn: directory.reviewedOn,
      text: false,
      applicationTools: false,
      imageUnderstanding: false,
      imageEditing: false,
      nativeImage: false,
      nativeImageStatus: "unsupported",
      nativeVideo: false,
    };
  }
  const verified =
    directory.schema === 1 &&
    directory.scope === "creation" &&
    runtime.enabled &&
    runtime.creationEnabled !== false &&
    runtime.creationSupported !== false &&
    runtime.status === "ready" &&
    runtime.protocol === entry.protocol;
  const selected = model || runtime.defaultModel || runtime.models.find((m) => m.isDefault)?.id;
  const found = runtime.models.find((m) => m.id === selected);
  const policy = modelPolicy(runtime.kind, selected ?? "");
  const usable = verified && (!selected || !!found) && policy.text !== false;
  const text = usable && entry.text && runtime.capabilities?.text === true;
  const applicationTools =
    usable &&
    policy.tools !== false &&
    found?.creationTools !== false &&
    entry.applicationTools &&
    runtime.capabilities?.tools === true;
  const image = entry.nativeImage;
  const catalogModel =
    image?.orchestratorModel === "runtime-catalog" &&
    runtime.models.some((available) => !model || available.id === model);
  const result = image && applicationTools && catalogModel ? await probe?.().catch(() => false) : false;
  const modelFeatures = modelCapabilities({
    tools: applicationTools,
    input: supportsImageInput(runtime.capabilities, found) ? ["image"] : [],
    output: image !== null && result === (image.version ?? true) ? ["image"] : [],
  });
  const nativeImage = image !== null && supportsMedia(modelFeatures, [], ["image"]);
  return {
    catalogVersion: directory.version,
    reviewedOn: directory.reviewedOn,
    text,
    applicationTools,
    imageUnderstanding:
      usable &&
      policy.imageInput !== false &&
      entry.imageUnderstanding &&
      runtime.creationImageUnderstanding !== false &&
      supportsMedia(modelFeatures, ["image"], []),
    imageEditing: nativeImage && image.editing,
    nativeImage,
    nativeImageStatus: nativeImage ? "available" : image ? "unverified" : "unsupported",
    nativeVideo: usable && entry.nativeVideo,
  };
}
