import { allowsIdentity, ingressKind, type SecurityIngress } from "../auth/security-ingress.js";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces } from "node:os";
import { extname } from "node:path";
import { errorMessage, errorStatus } from "../../shared/errors.js";
import { SUPPORTED_LOCALES } from "../../shared/i18n/locale-policy.js";
import { INSTALL_ASSETS } from "../../shared/install-assets.js";
import {
  KNOWLEDGE_STYLES,
  CLI_STYLES,
  BOT_STYLES,
  DATABASE_STYLES,
  ORIGINAL_STORAGE_STYLES,
  GADGET_STYLES,
  GADGET_RUNTIME_ASSETS,
} from "../../shared/interface-assets.js";
import { CREATION_STYLES } from "../../shared/template-previews/assets.js";
import { storageBrowserId } from "../../shared/workspace-tools/storage-browser.js";
import type { PasswordAuth } from "../auth/contracts.js";
import { resolvePublicAsset, unauthorizedResponse } from "../auth/security.js";
import { sharedWorkspaceAllowed, memberApiAllowed } from "../auth/users/access.js";
import { serveOAuthCallback } from "../connections/integration/callback-page.js";
import { createInterfaceAssets } from "../http/interface-assets.js";
import { withRequestErrors } from "../http/request-handler.js";
import { respondJson } from "../http/respond.js";
import type { RouteContext } from "../http/router.js";
import { serveStaticAsset } from "../http/static-assets.js";

type IngressHandler = (context: RouteContext) => boolean | Promise<boolean>;

interface HttpServerOptions {
  ingress?: SecurityIngress;
  publicDir: string;
  ownsApplicationWorkspace(): boolean;
  applicationReady(): Promise<boolean>;
  cluster: { verify(request: IncomingMessage): Promise<unknown> } | null;
  botWebhook: IngressHandler;
  cliRequest: IngressHandler;
  publicAccount?(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean>;
  passwordAuth: Pick<PasswordAuth, "handle" | "isAuthorized" | "handleSecurity">;
  provisionLocalCli(): unknown;
  maintenanceOperation(): Promise<string | undefined>;
  dispatchApiRoute: IngressHandler;
  requestSettled(): void;
}

export const applicationMime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

const loginAssets = new Set([
  ...CREATION_STYLES,
  ...SUPPORTED_LOCALES.map((locale) => `/locales/${locale.code}.json`),
  "/",
  "/index.html",
  "/style.css",
  "/workbench.css",
  "/documents.css",
  "/creative.css",
  "/document-authoring.css",
  "/document-workspace.css",
  "/document-code.css",
  "/document-publication.css",
  "/workbench-forms.css",
  ...KNOWLEDGE_STYLES,
  ...CLI_STYLES,
  ...BOT_STYLES,
  ...DATABASE_STYLES,
  ...ORIGINAL_STORAGE_STYLES,
  ...GADGET_STYLES,
  ...GADGET_RUNTIME_ASSETS,
  "/database-maintenance.bundle.js",
  "/source-import.css",
  "/publishing.css",
  "/builds.css",
  "/delivery.css",
  "/social.css",
  "/session-workspace.css",
  "/message-composer.css",
  "/settings-workspace.css",
  "/workbench-chrome.css",
  "/workbench-layout.css",
  "/appearance.css",
  "/favicon.svg",
  "/auth-bootstrap.js",
  "/i18n.js",
  "/http-client.js",
  "/panda-brand.js",
  "/assets/panda-mark.svg",
  ...INSTALL_ASSETS,
]);

function isInterfacePage(method: string | undefined, pathname: string) {
  return (
    method === "GET" &&
    (Boolean(storageBrowserId(pathname)) ||
      ["/", "/invite", "/verify-email", "/reset-password", "/reset-password/new"].includes(pathname) ||
      /^\/(?:settings(?:\/[^/]+)?|workspace|bots(?:\/tasks|\/[a-f0-9-]{36}\/(?:chat|tasks|integrations))?|tasks|projects|project|documents|deliverables|connections|create|creation\/[^/]+|skills(?:\/[^/]+)?|publish(?:\/[^/]+)?|new|task\/[^/]+|tools\/[a-z0-9-]+(?:\/terminal\/[a-f0-9-]{36})?)\/?$/.test(
        pathname,
      ))
  );
}

async function checkListener(
  { ownsApplicationWorkspace, applicationReady, cluster }: HttpServerOptions,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) {
  if (["/health/startup", "/health/liveness", "/health/readiness"].includes(url.pathname)) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      respondJson(res, 405, { error: "Method not allowed" }, { allow: "GET, HEAD" });
      return false;
    }
    const healthy = url.pathname === "/health/readiness" ? await applicationReady() : ownsApplicationWorkspace();
    respondJson(res, healthy ? 200 : 503, { ok: healthy });
    return false;
  }
  if (cluster) {
    try {
      await cluster.verify(req);
    } catch (error) {
      respondJson(res, errorStatus(error), { error: errorMessage(error), code: "cluster_request_rejected" });
      return false;
    }
  }
  return true;
}
async function independentEntry(
  { botWebhook, cliRequest, publicAccount, passwordAuth, provisionLocalCli }: HttpServerOptions,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  maintenance: boolean,
) {
  const kind = ingressKind(url.pathname);
  if (maintenance && ["oauth", "bot", "cli", "activation"].includes(kind)) {
    respondJson(res, 403, { error: "users.workspaceRestricted" });
    return true;
  }
  if (kind === "oauth") return serveOAuthCallback(req, res, url);
  if (kind === "bot") return botWebhook({ req, res, url });
  if (kind === "cli") return cliRequest({ req, res, url });
  if (kind === "activation") return publicAccount?.(req, res, url);
  if (kind !== "session" || !(await passwordAuth.handle(req, res, url))) return false;
  if (url.pathname === "/api/auth/setup" && req.method === "POST" && res.statusCode === 200) await provisionLocalCli();
  return true;
}

/** Authenticated HTTP ingress, health probes and interface assets share one listener. */
export function createApplicationHttpServer(options: HttpServerOptions) {
  const { ingress, publicDir, passwordAuth, maintenanceOperation, dispatchApiRoute, requestSettled } = options;
  const interfaceAssets = createInterfaceAssets(publicDir);
  function serveInterfaceAsset(req: IncomingMessage, res: ServerResponse, pathname: string) {
    const file = resolvePublicAsset(pathname, publicDir);
    if (!file) return false;
    serveStaticAsset(
      req,
      res,
      file,
      applicationMime[extname(file)] || "application/octet-stream",
      interfaceAssets.get(file),
    );
    return true;
  }
  let requestsInFlight = 0;
  async function handleRequest(req: IncomingMessage, res: ServerResponse) {
    let url: URL;
    try {
      url = new URL(req.url || "/", "http://localhost");
    } catch {
      respondJson(res, 400, { error: "Invalid request URL" });
      return;
    }
    if (!(await checkListener(options, req, res, url))) return;
    const rules = ingress ? await ingress.rules(req) : undefined;
    const reject = () => respondJson(res, 403, { error: "users.workspaceRestricted" }, { "cache-control": "no-store" });
    if (rules === null) return reject();
    if (await independentEntry(options, req, res, url, rules?.maintenance ?? false)) return;
    const appRoute = isInterfacePage(req.method, url.pathname);
    const assetPath = appRoute ? "/" : url.pathname;
    if (!(await passwordAuth.isAuthorized(req))) {
      if ((appRoute || loginAssets.has(url.pathname)) && serveInterfaceAsset(req, res, assetPath)) return;
      unauthorizedResponse(res);
      return;
    }
    if (rules && !allowsIdentity(req, rules)) {
      if ((appRoute || loginAssets.has(url.pathname)) && serveInterfaceAsset(req, res, assetPath)) return;
      return reject();
    }
    if (ingress && (url.pathname === "/api/events" || req.headers.accept?.includes("text/event-stream")))
      res.once(
        "close",
        ingress.watch(req, () => res.destroy()),
      );
    if (!sharedWorkspaceAllowed(req) && !memberApiAllowed(url.pathname, req.method ?? "")) {
      respondJson(res, 403, { error: "users.workspaceRestricted" });
      return;
    }
    if (url.pathname === "/api/system/database/maintenance" && req.method === "GET") {
      const operationId = await maintenanceOperation();
      respondJson(res, 200, { operationId: operationId ?? "", status: "complete" }, { "cache-control": "no-store" });
      return;
    }
    if (await passwordAuth.handleSecurity?.(req, res, url)) return;
    if (await dispatchApiRoute({ req, res, url })) return;
    if (serveInterfaceAsset(req, res, assetPath)) return;
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }

  const server = createServer(
    withRequestErrors(async (req, res) => {
      requestsInFlight++;
      try {
        await handleRequest(req, res);
      } finally {
        requestsInFlight--;
        requestSettled();
      }
    }),
  );
  // Large RPC responses and SSE streams can outlast Bun's default keep-alive timer.
  server.keepAliveTimeout = 0;
  return { server, activeRequests: () => requestsInFlight };
}

interface HttpListenOptions {
  host: string;
  port: number;
  localhostOnly: boolean;
  passwordAuth: Pick<PasswordAuth, "passwordSetupRequired" | "installationCode">;
  started(): void;
}

export function listenForApplicationRequests(
  server: Server,
  { host, port, localhostOnly, passwordAuth, started }: HttpListenOptions,
) {
  server.listen(port, host, () => {
    started();
    console.log(`PandaForce listening on http://${host}:${port}`);
    if (passwordAuth.passwordSetupRequired()) {
      console.warn(
        `[panda-force] Create your administrator account in the browser. No password startup options are required.`,
      );
      console.warn(`[panda-force] Remote installation code: ${passwordAuth.installationCode()}`);
    }
    if (!localhostOnly) {
      const addresses = Object.values(networkInterfaces())
        .flat()
        .filter((entry): entry is NonNullable<typeof entry> => !!entry && entry.family === "IPv4" && !entry.internal);
      for (const entry of addresses) console.log(`LAN: http://${entry.address}:${port} (authentication required)`);
    }
  });
}
