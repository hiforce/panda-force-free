import { CliError, cliId, cliObject, cliText } from "../../../shared/cli/contracts.js";
import type { SiteBuild } from "../../../shared/builds/jobs.js";
import type { SitePublication } from "../../../shared/delivery/contracts.js";
import type { SocialPublication, SocialWorkflowKind } from "../../../shared/delivery/social.js";
import { isRecord } from "../../../shared/records.js";
import type { SiteBuildService } from "../../builds/service.js";
import type { SocialPublicationService } from "../../delivery/social/service.js";
import type { CliApplicationHandler, CliContentCommands } from "../commands.js";

function publicBuild(build: SiteBuild) {
  const { id, engine, phase, spaceId, createdAt, updatedAt, outputBytes, fileCount, artifactAvailable } = build;
  return { id, engine, phase, spaceId, createdAt, updatedAt, outputBytes, fileCount, artifactAvailable };
}

function websiteView({ plan, job }: SitePublication) {
  const receipt = job.receipt;
  return {
    publication: {
      id: plan.id,
      buildId: plan.buildId,
      targetId: plan.connectionId,
      fingerprint: plan.fingerprint,
      phase: job.phase,
      step: job.step,
      updatedAt: job.updatedAt,
      receipt: receipt
        ? { releaseId: receipt.releaseId, publicUrl: receipt.publicUrl, publishedAt: receipt.publishedAt }
        : null,
    },
  };
}

function socialView(record: SocialPublication, kind: SocialWorkflowKind) {
  const { plan, phase, updatedAt } = record;
  const receipt = isRecord(record.receipt)
    ? Object.fromEntries(
        Object.entries(record.receipt).filter(
          ([key, value]) =>
            ["postId", "articleId", "url", "publishedAt"].includes(key) &&
            (typeof value === "string" || typeof value === "number"),
        ),
      )
    : null;
  return {
    publication: {
      id: plan.id,
      kind,
      targetId: plan.connectionId,
      phase,
      fingerprint: plan.fingerprint,
      updatedAt,
      receipt,
    },
  };
}

export function cliDeliveryCommands(options: {
  authorize(owner: string, project: string, write?: boolean): Promise<void>;
  builds: Pick<SiteBuildService, "list" | "detail" | "start" | "logs" | "cancel">;
  website: {
    detail(owner: string, id: string): Promise<SitePublication>;
    prepare(owner: string, value: unknown): Promise<SitePublication>;
    publish(owner: string, id: string, fingerprint: string): Promise<SitePublication>;
    reconcile(owner: string, id: string): Promise<SitePublication>;
  };
  social: Pick<SocialPublicationService, "detail" | "prepare" | "prepareArticlePublish" | "submit"> & {
    recovery?: Pick<NonNullable<SocialPublicationService["recovery"]>, "inspect" | "adopt">;
  };
  targets(owner: string, project: string): Promise<{ website: unknown[]; social: unknown[] }>;
}): NonNullable<CliContentCommands["application"]> {
  const scoped =
    (
      run: (owner: string, project: string, args: Record<string, unknown>) => Promise<unknown>,
      write = false,
    ): CliApplicationHandler =>
    async ({ owner }, args, signal) => {
      const project = cliId(args.project);
      await options.authorize(owner, project, write);
      signal.throwIfAborted();
      return run(owner, project, args);
    };
  async function requireBuild(owner: string, project: string, id: unknown) {
    const build = await options.builds.detail(cliId(id), owner);
    if ((build.sourceSnapshot?.projectId ?? build.projectId ?? "personal") !== project)
      throw new CliError("notFound", 404);
    return build;
  }
  async function requireWebsite(owner: string, project: string, id: unknown) {
    const record = await options.website.detail(owner, cliId(id));
    if ((record.plan.sourceProjectId ?? record.plan.projectId) !== project) throw new CliError("notFound", 404);
    return record;
  }
  async function requireSocial(owner: string, project: string, kind: SocialWorkflowKind, id: unknown) {
    const record = await options.social.detail(owner, kind, cliId(id));
    if ((record.plan.sourceProjectId ?? record.plan.projectId) !== project) throw new CliError("notFound", 404);
    return record;
  }
  function fingerprint(value: unknown) {
    const hash = cliText(value, 64);
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new CliError("invalidInput");
    return hash;
  }
  const prepareSocial = (kind: "x-post" | "x-article-draft") =>
    scoped(async (owner, project, args) => {
      const payload = cliObject(args.payload, ["variantId", "connectionId"]);
      const record = await options.social.prepare(owner, { ...payload, id: cliId(args.requestId) }, { project, kind });
      return socialView(record, kind);
    }, true);
  const submitSocial = (kind: SocialWorkflowKind) =>
    scoped(async (owner, project, args) => {
      const { plan } = await requireSocial(owner, project, kind, args.id);
      const payload = cliObject(args.payload, ["acceptPlatformCosts", "acceptPlatformEligibility", "resume"]);
      return socialView(
        await options.social.submit(owner, {
          ...payload,
          id: plan.id,
          kind,
          fingerprint: fingerprint(args.fingerprint),
        }),
        kind,
      );
    }, true);
  function articleKind(value: unknown) {
    if (value === undefined || value === "draft") return "x-article-draft";
    if (value === "publish") return "x-article-publish";
    throw new CliError("invalidInput");
  }
  const recover = (article: boolean) =>
    scoped(async (owner, project, args) => {
      const kind = article ? articleKind(args.stage) : "x-post";
      const { plan } = await requireSocial(owner, project, kind, args.id);
      const stable = fingerprint(args.fingerprint);
      if (plan.fingerprint !== stable) throw new CliError("conflict", 409);
      const { recovery } = options.social;
      if (!recovery) throw new CliError("notReady", 409);
      const { action, ...payload } = cliObject(args.payload, [
        "action",
        "stepId",
        "remoteId",
        "acceptLookupCosts",
        "evidenceId",
        "acceptExistingResult",
      ]);
      const input = { id: plan.id, kind, fingerprint: stable, ...payload };
      if (action === "inspect") {
        const evidence = await recovery.inspect(owner, input);
        return {
          evidence: {
            id: evidence.id,
            stepId: evidence.stepId,
            status: evidence.status,
            observedAt: evidence.observedAt,
            expiresAt: evidence.expiresAt,
          },
        };
      }
      if (action === "adopt") return socialView(await recovery.adopt(owner, input), kind);
      throw new CliError("invalidInput");
    }, true);
  return {
    "publish.x-post.reconcile": recover(false),
    "publish.x-article.reconcile": recover(true),
    "builds.list": scoped(async (owner, project, args) => ({
      builds: (await options.builds.list(cliId(args.space), project, owner)).map(publicBuild),
    })),
    "builds.read": scoped(async (owner, project, args) => ({
      build: publicBuild(await requireBuild(owner, project, args.id)),
    })),
    "builds.start": scoped(async (owner, project, args) => {
      const payload = cliObject(args.payload, [
        "engine",
        "locale",
        "title",
        "url",
        "basePath",
        "spaceVersion",
        "nativeTheme",
      ]);
      if (!Number.isSafeInteger(payload.spaceVersion)) throw new CliError("invalidInput");
      const build = await options.builds.start(
        { ...payload, spaceId: cliId(args.space), projectId: project, id: cliId(args.requestId) },
        owner,
      );
      return { build: publicBuild(build) };
    }, true),
    "builds.logs": scoped(async (owner, project, args) => {
      const build = await requireBuild(owner, project, args.id);
      return { id: build.id, logs: await options.builds.logs(build.id, owner) };
    }),
    "builds.cancel": scoped(async (owner, project, args) => {
      const build = await requireBuild(owner, project, args.id);
      return { build: publicBuild(await options.builds.cancel(build.id, owner)) };
    }, true),
    "publish.targets.list": scoped((owner, project) => options.targets(owner, project)),
    "publish.website.status": scoped(async (owner, project, args) =>
      websiteView(await requireWebsite(owner, project, args.id)),
    ),
    "publish.website.prepare": scoped(async (owner, project, args) => {
      const payload = cliObject(args.payload, ["buildId", "connectionId", "connectionVersion"]);
      await requireBuild(owner, project, payload.buildId);
      return websiteView(
        await options.website.prepare(owner, { ...payload, projectId: project, id: cliId(args.requestId) }),
      );
    }, true),
    "publish.website.commit": scoped(async (owner, project, args) => {
      const { plan } = await requireWebsite(owner, project, args.id);
      return websiteView(await options.website.publish(owner, plan.id, fingerprint(args.fingerprint)));
    }, true),
    "publish.website.reconcile": scoped(async (owner, project, args) => {
      const { plan } = await requireWebsite(owner, project, args.id);
      return websiteView(await options.website.reconcile(owner, plan.id));
    }, true),
    "publish.x-post.status": scoped(async (owner, project, args) =>
      socialView(await requireSocial(owner, project, "x-post", args.id), "x-post"),
    ),
    "publish.x-post.prepare": prepareSocial("x-post"),
    "publish.x-post.submit": submitSocial("x-post"),
    "publish.x-article.status": scoped(async (owner, project, args) => {
      const kind = articleKind(args.stage);
      return socialView(await requireSocial(owner, project, kind, args.id), kind);
    }),
    "publish.x-article.draft": prepareSocial("x-article-draft"),
    "publish.x-article.prepare": scoped(async (owner, project, args) => {
      const { plan } = await requireSocial(owner, project, "x-article-draft", args.id);
      const record = await options.social.prepareArticlePublish(
        owner,
        { id: cliId(args.requestId), draftId: plan.id },
        project,
      );
      return socialView(record, "x-article-publish");
    }, true),
    "publish.x-article.submit-draft": submitSocial("x-article-draft"),
    "publish.x-article.submit": submitSocial("x-article-publish"),
  };
}
