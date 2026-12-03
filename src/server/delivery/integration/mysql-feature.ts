import { accountRoutes } from "../../connections/integration/account-routes.js";
import type { createMySQLPublicationConnections } from "../../connections/integration/mysql-feature.js";
import type { RouteContext } from "../../http/router.js";
import type { XJsonTransport } from "../adapters/x/http.js";
import { nativePublicationStore, SitePublicationWorkflows } from "../service.js";
import { MySQLPublicationWorker } from "../worker.js";
import type { PublicationSources } from "../ports.js";
import type { NativeSitePublicationJobs, NativeSitePublicationRecords } from "../site-storage-port.js";
import type { AsyncSocialSources } from "../social/async-ports.js";
import type { SocialWorkflowKind } from "../../../shared/delivery/social.js";
import type { NativeWorkflowPersistence } from "../workflow-storage-port.js";
import { mysqlSocialAccounts } from "./mysql-social-accounts.js";
import { createMySQLSocialPublicationFeature } from "./mysql-social-feature.js";
import { publicationRoutes } from "./routes.js";
import { siteDeliveryAdapters } from "./site-adapters.js";
import { socialPublicationRoutes } from "./social-routes.js";
/** An explicit native backend opens no business SQLite connection. The caller verifies schema/data before start(). */
export function createMySQLSitePublicationFeature(options: {
  store: NativeSitePublicationRecords & NativeSitePublicationJobs;
  workflow: (kind: SocialWorkflowKind) => NativeWorkflowPersistence;
  connectionFeature: ReturnType<typeof createMySQLPublicationConnections>;
  sources: PublicationSources<void | Promise<void>>;
  socialSources: AsyncSocialSources;
  owner: (context: RouteContext) => string;
  transport?: XJsonTransport;
}) {
  const { accounts, accountTokens, consent, connections, credentials, targets, sites, trust } =
    options.connectionFeature;
  const social = createMySQLSocialPublicationFeature({
    workflow: options.workflow,
    sources: options.socialSources,
    accounts: mysqlSocialAccounts(accounts, accountTokens),
    transport: options.transport,
  });
  let worker: MySQLPublicationWorker;
  const service = new SitePublicationWorkflows(
    options.sources,
    connections,
    nativePublicationStore(options.store),
    () => worker.wake(),
  );
  worker = new MySQLPublicationWorker(
    options.store,
    siteDeliveryAdapters(targets, sites, (owner, id) => connections.owned(owner, id), credentials),
    (owner, plan, checkOnly) => service.assertExecutable(owner, plan, checkOnly),
    (code) => console.warn("[publication]", code),
  );
  return {
    connections,
    service,
    accounts,
    social: social.service,
    consent,
    credentials,
    trust,
    routes: [
      ...publicationRoutes(connections, credentials, trust, service, options.owner),
      ...accountRoutes(accounts, consent, options.owner),
      ...socialPublicationRoutes(social.service, options.owner),
    ],
    start() {
      worker.start();
      social.start();
    },
    async idle() {
      await Promise.all([worker.idle(), social.idle()]);
    },
    async stop() {
      await Promise.all([worker.stop(), social.stop()]);
    },
  };
}
