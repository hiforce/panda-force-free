import type { RouteContext } from "../../http/router.js";
import type { createPublicationConnections } from "../../connections/integration/feature.js";
import type { PublicationSources } from "../ports.js";
import type { SitePublicationJobs, SitePublicationRecords } from "../site-storage-port.js";
import { PublicationService } from "../service.js";
import { PublicationWorker } from "../worker.js";
import { accountRoutes } from "../../connections/integration/account-routes.js";
import { publicationRoutes } from "./routes.js";
import { siteDeliveryAdapters } from "./site-adapters.js";
import { createSocialPublicationFeature } from "./social-feature.js";
import { socialAccounts } from "./social-accounts.js";
import { socialPublicationRoutes } from "./social-routes.js";
import type { SocialSources } from "../social/ports.js";

export function createSitePublicationFeature(options: {
  workflow: Parameters<typeof createSocialPublicationFeature>[0]["workflow"];
  openSiteStore: () => SitePublicationRecords & SitePublicationJobs;
  connectionFeature: ReturnType<typeof createPublicationConnections>;
  sources: PublicationSources;
  socialSources: SocialSources;
  owner: (context: RouteContext) => string;
}) {
  const { accounts, accountTokens, consent, connections, credentials, targets, sites, trust } =
    options.connectionFeature;
  const social = createSocialPublicationFeature({
    workflow: options.workflow,
    sources: options.socialSources,
    accounts: socialAccounts(accounts, accountTokens),
  });
  const store = options.openSiteStore();
  let worker: PublicationWorker;
  const service = new PublicationService(options.sources, connections, store, () => worker.wake());
  worker = new PublicationWorker(
    store,
    siteDeliveryAdapters(targets, sites, (owner, id) => connections.owned(owner, id), credentials),
    (owner, plan, checkOnly) => service.assertExecutable(owner, plan, checkOnly),
    (code) => console.warn("[publication]", code),
  );
  worker.wake();
  return {
    connections,
    service,
    accounts,
    social: social.service,
    routes: [
      ...publicationRoutes(connections, credentials, trust, service, options.owner),
      ...accountRoutes(accounts, consent, options.owner),
      ...socialPublicationRoutes(social.service, options.owner),
    ],
    stop: async () => {
      await Promise.all([worker.stop(), social.stop()]);
    },
  };
}
