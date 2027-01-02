import { join } from "node:path";
import { reportDiagnostic } from "../../shared/diagnostics.js";
import { isRecord } from "../../shared/records.js";
import { resolveAppServerConnection } from "../bridge/app-server-connection.js";
import { createInstalledEngine } from "../engines/installed.js";
import { nativeProcessLaunchSocket, nativeProcessScratch, nativeProcessSocket } from "../engines/native-process.js";
import { ReviewDiffStore } from "../review/state.js";
import { ENGINE_IMAGE_PREFIX, EngineImages } from "../workspace/engine-images.js";
import { createLocalImagePresenter } from "../workspace/image-presentation.js";
import type { ApplicationPlatform } from "./platform.js";
import type { ApplicationConfig } from "./types.js";

export async function resolveNativeWorkspace(config: ApplicationConfig) {
  // Keep the selected backend across reconnects so another writer cannot take over shared sessions.
  const connection = resolveAppServerConnection(process.env, config.homeDir);
  const socket = connection.mode === "shared" ? nativeProcessSocket() : nativeProcessLaunchSocket();
  const processRoot = socket ? await nativeProcessScratch() : undefined;
  return { connection, scratchRoot: processRoot ?? join(config.stateRoot, "harness") };
}

export function createApplicationEngineImages(
  config: ApplicationConfig,
  platform: Pick<ApplicationPlatform, "attachmentStorage" | "auth">,
  read: ConstructorParameters<typeof EngineImages>[2],
) {
  const { attachmentStorage, auth } = platform;
  const engineImages = new EngineImages(
    join(config.stateRoot, "cache", "viewed-images"),
    [...config.imageRoots, ...(config.allowExternalDirectories ? ["/dev/shm"] : [])],
    read,
    Date.now,
    auth.authState.secret ?? undefined,
  );
  const present = createLocalImagePresenter({
    cwd: config.defaultCwd,
    home: config.homeDir,
    allowedRoots: config.imageRoots,
    engineReference: (path: unknown, id: unknown) => engineImages.reference(path, id),
  });
  function presentBrowserData<T>(value: T): T {
    const projected = present(attachmentStorage ? attachmentStorage.present(value) : value);
    // Capture engine-only previews while the tool still owns its temporary files.
    // Avoid re-reading an entire thread on history refresh or blocking live delivery.
    if (isRecord(projected) && projected.method === "item/completed" && isRecord(projected.params)) {
      const item = projected.params.item;
      if (isRecord(item) && item.type === "imageView") {
        const paths = [item.path, ...(Array.isArray(item.imagePaths) ? item.imagePaths : [])];
        for (const path of new Set(paths)) {
          if (typeof path !== "string" || !path.startsWith(ENGINE_IMAGE_PREFIX)) continue;
          const token = new URLSearchParams(path.slice(path.indexOf("?") + 1)).get("token");
          if (token) void engineImages.image(token).catch((error) => reportDiagnostic("images.capture", error));
        }
      }
    }
    return projected;
  }
  return { engineImages, presentBrowserData };
}

type EngineImagesPresentation = ReturnType<typeof createApplicationEngineImages>;

export function createApplicationNativeEngine(
  config: ApplicationConfig,
  ports: Pick<
    Parameters<typeof createInstalledEngine>[0],
    "connection" | "isShuttingDown" | "admit" | "authorize" | "broadcast"
  >,
  images: EngineImagesPresentation,
) {
  const reviewDiffs = new ReviewDiffStore();
  const installed = createInstalledEngine({
    id: config.engineId,
    autoContinueAfterOverload: config.autoContinueAfterOverload,
    defaultCwd: config.defaultCwd,
    home: config.homeDir,
    version: config.version,
    sessionsRoot: config.defaultCodexSessionsRoot,
    reviewDiffs,
    ...ports,
  });
  const { driver, request: rawRequest, ...native } = installed;

  async function request(method: string, params: Record<string, unknown> = {}) {
    return images.presentBrowserData(await rawRequest(method, params));
  }

  function sendRaw(message: object) {
    if (!isRecord(message) || (typeof message.id !== "string" && typeof message.id !== "number"))
      throw new Error("Invalid engine response identity");
    driver.respond(message.id, message.result, message.error);
  }

  return {
    ...native,
    driver,
    request,
    sendRaw,
    reviewDiffs,
    ...images,
    listModels: () => rawRequest("model/list", {}),
  };
}

export type NativeWorkspace = Awaited<ReturnType<typeof resolveNativeWorkspace>>;
export type ApplicationNativeEngine = ReturnType<typeof createApplicationNativeEngine>;
