import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { closeCreativeText } from "../creative/assets/projection.js";
import { drainCatalogUpdates } from "../projects/publish.js";
import type { ApplicationBrowserRuntime } from "./browser-runtime.js";
import type { createApplicationCli } from "./cli.js";
import type { ApplicationConversationRuntime } from "./conversation-runtime.js";
import { listenForApplicationRequests } from "./http-server.js";
import { startApplicationBackground, startApplicationIngress } from "./lifecycle.js";
import type { ApplicationNativeEngine } from "./native-engine.js";
import type { ApplicationOperations } from "./operations.js";
import type { ApplicationCluster, ApplicationPlatform } from "./platform.js";
import type { createApplicationPublication } from "./publication.js";
import type { createApplicationShutdown } from "./shutdown.js";
import type { ApplicationConfig } from "./types.js";
import type { ApplicationWorkspace } from "./workspace.js";

interface RunOptions {
  config: ApplicationConfig;
  platform: ApplicationPlatform;
  workspace: ApplicationWorkspace;
  engine: ApplicationNativeEngine;
  conversationRuntime: ApplicationConversationRuntime;
  operations: ApplicationOperations;
  publication: Awaited<ReturnType<typeof createApplicationPublication>>;
  cli: ReturnType<typeof createApplicationCli>;
  browser: ApplicationBrowserRuntime;
  cluster: ApplicationCluster;
  shutdown: ReturnType<typeof createApplicationShutdown>;
}

function ensureClientBundle({ appRoot, publicDir }: ApplicationConfig) {
  if (process.env.NODE_ENV === "production") {
    if (!existsSync(resolve(publicDir, "app.bundle.js")))
      throw new Error("Production frontend bundle is missing; build the image first");
    return;
  }
  // Development uses the same package build as the image.
  const frontendBuild = Bun.spawnSync(["bun", "run", "build:client"], {
    cwd: appRoot,
    stdout: "inherit",
    stderr: "inherit",
  });
  if (frontendBuild.exitCode !== 0) throw new Error("Frontend build failed; see build:client output");
}

export function runApplication({
  config,
  platform,
  workspace,
  engine,
  conversationRuntime,
  operations,
  publication,
  cli,
  browser,
  cluster,
  shutdown,
}: RunOptions) {
  const {
    auth: { localAccountFeature, passwordAuth },
    database,
  } = platform;
  const {
    projects: { catalog },
    documents: { documentFeature },
    extensions,
    originalStorage,
  } = workspace;
  const { driver, goals } = engine;
  const { content, media, close: closeConversations } = conversationRuntime;
  const { botFeature, gadgetFeature } = operations;
  const { cliFeature, provisionLocalCli } = cli;
  const { creationFeature, searchFeature, knowledgeFeature, closeMaterialText, personalContent } = content;
  const { editorialFeature, siteBuildFeature, sitePublicationFeature, startDelivery } = publication;
  const {
    pluginFeature,
    skillFeature,
    skillWorkspaceFeature,
    portableTemplateFeature,
    templatePreviewFeature,
    nativeSampleFeature,
    nativeThemeFeature,
    nativeSlidesFeature,
    packageSourceFeature,
  } = extensions;
  shutdown.configure({
    stopAdmission() {
      goals.stop();
      siteBuildFeature.stop();
      pluginFeature.stop();
    },
    drainConversations: closeConversations,
    background: {
      cli: cliFeature,
      bots: botFeature,
      search: searchFeature,
      closeCreativeText,
      closeMaterialText,
      originals: originalStorage,
      knowledge: knowledgeFeature,
      creation: creationFeature,
      media: media.jobs,
      personal: personalContent,
      publication: sitePublicationFeature,
      editorial: editorialFeature,
      previews: templatePreviewFeature,
      samples: nativeSampleFeature,
      builds: siteBuildFeature,
      themes: nativeThemeFeature,
      slides: nativeSlidesFeature,
      sources: packageSourceFeature,
    },
    storage: {
      drainCatalog: drainCatalogUpdates,
      plugins: pluginFeature,
      skills: skillFeature,
      skillWorkspace: skillWorkspaceFeature,
      gadgets: gadgetFeature,
      portable: portableTemplateFeature,
      documents: documentFeature,
      catalog,
      accounts: localAccountFeature,
      database,
      cluster,
    },
    engine: driver,
    closeConnections: browser.close,
    activeRequests: browser.activeRequests,
    server: browser.server,
  });
  ensureClientBundle(config);
  localAccountFeature?.start();
  driver.start();
  startDelivery();
  startApplicationBackground({
    search: searchFeature,
    editorial: editorialFeature,
    creation: creationFeature,
    media: { start: () => media.recover(content) },
    knowledge: knowledgeFeature,
    previews: templatePreviewFeature,
    goals,
  });
  listenForApplicationRequests(browser.server, {
    host: config.host,
    port: config.port,
    localhostOnly: config.localhostOnly,
    passwordAuth,
    started: () => {
      void provisionLocalCli();
      startApplicationIngress({
        sources: packageSourceFeature,
        themes: nativeThemeFeature,
        slides: nativeSlidesFeature,
        samples: nativeSampleFeature,
      });
    },
  });
  botFeature.start();
  originalStorage.start();
  process.on("SIGINT", shutdown.stop);
  process.on("SIGTERM", shutdown.stop);
}
