import { isRecord } from "../../shared/records.js";
import { ENGINE_IMAGE_PREFIX } from "./engine-images.js";
import { resolveLocalImage } from "./images.js";

type ImagePresentationOptions = NonNullable<Parameters<typeof resolveLocalImage>[1]> & {
  engineReference?(path: unknown, id: unknown): string | null;
};

// Native generation items include both a durable local image and its base64
// result. Browser history needs only the file reference, never another copy of
// the image inside its JSON. Leave native/model state untouched.
export function createLocalImagePresenter({ engineReference, ...options }: ImagePresentationOptions) {
  function present<T>(value: T): T;
  function present(value: unknown): unknown {
    if (!value || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      const result = value.map((child: unknown) => present(child));
      return result.some((child, index) => child !== value[index]) ? result : value;
    }
    if (!isRecord(value)) return value;
    let result = value;
    if (value.type === "imageView" && engineReference) {
      const reference = (path: unknown) => {
        if (typeof path !== "string" || path.startsWith(ENGINE_IMAGE_PREFIX)) return path;
        try {
          resolveLocalImage(path, options);
          return path;
        } catch {
          return engineReference(path, value.id) || path;
        }
      };
      if (typeof value.path === "string") {
        const path = reference(value.path);
        if (path !== value.path) result = { ...value, path };
      }
      if (Array.isArray(value.imagePaths)) {
        const originalPaths: readonly unknown[] = value.imagePaths;
        const imagePaths = originalPaths.map(reference);
        if (imagePaths.some((path, index) => path !== originalPaths[index])) result = { ...result, imagePaths };
      }
    }
    if (value.type === "imageGeneration" && typeof value.savedPath === "string" && typeof value.result === "string") {
      try {
        resolveLocalImage(value.savedPath, options);
        const { result: omitted, ...metadata } = value;
        result = metadata;
      } catch {
        // Keep the original representation if the saved image is unavailable.
      }
    }
    for (const [key, child] of Object.entries(result)) {
      const next = present(child);
      if (next !== child) {
        if (result === value) result = { ...value };
        result[key] = next;
      }
    }
    return result;
  }
  return present;
}
