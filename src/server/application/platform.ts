import { existsSync } from "node:fs";
import { join } from "node:path";
import { readClusterConfig } from "../cluster/config.js";
import { createClusterWorker } from "../cluster/worker.js";
import { createDatabaseReadiness } from "../database/health.js";
import { createImageThumbnailCache } from "../workspace/image-thumbnails.js";
import { createOssAttachmentStorage, readOssAttachmentConfig } from "../workspace/oss-attachments.js";
import { createApplicationAuthentication } from "./authentication.js";
import { bootstrapApplicationDatabase } from "./database/bootstrap.js";
import { createMySQLRuntimeStores } from "./database/runtime-stores.js";
import type { ApplicationConfig } from "./types.js";

export async function createApplicationPlatform(config: ApplicationConfig, assertStartupAuth: () => void) {
  const initialDatabaseChoice =
    !existsSync(config.projectCatalogPath) &&
    !existsSync(join(config.stateRoot, "data", "documents.sqlite")) &&
    !existsSync(join(config.stateRoot, "data", "bot-tasks.sqlite"));
  const database = await bootstrapApplicationDatabase(config.stateRoot, {
    initialChoiceRequired: initialDatabaseChoice,
    host: config.host,
    port: config.port,
    publicDir: config.publicDir,
    projectVisibilityPath: config.projectVisibilityPath,
  });
  const stores = database.sql
    ? await createMySQLRuntimeStores(database.sql, { stateRoot: config.stateRoot, homeDir: config.homeDir })
    : null;
  const databaseReady = createDatabaseReadiness(database.sql);
  const attachmentStorage = createOssAttachmentStorage(readOssAttachmentConfig());
  const imageThumbnail = createImageThumbnailCache();
  const auth = await createApplicationAuthentication(config, stores, assertStartupAuth);
  return { initialDatabaseChoice, database, stores, databaseReady, attachmentStorage, imageThumbnail, auth };
}

export async function claimApplicationWorkspace(connectionMode: string) {
  const clusterConfig = readClusterConfig();
  if (clusterConfig?.role === "gateway") throw new Error("Start gateways with bun run start");
  if (clusterConfig && connectionMode !== "isolated")
    throw new Error("Cluster workers require an isolated engine so ownership loss can stop the writer");
  const cluster = clusterConfig
    ? await createClusterWorker(clusterConfig, () => process.kill(process.pid, "SIGTERM"))
    : null;
  return { cluster, clustered: clusterConfig !== null };
}

export type ApplicationPlatform = Awaited<ReturnType<typeof createApplicationPlatform>>;
export type ApplicationCluster = Awaited<ReturnType<typeof claimApplicationWorkspace>>["cluster"];
