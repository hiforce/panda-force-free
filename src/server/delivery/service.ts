import type { AwaitableStore } from "../../shared/async-store.js";
import { mapMetadata } from "../../shared/async-value.js";
import type { SitePublicationPlan } from "../../shared/delivery/contracts.js";
import { DeliveryError } from "./errors.js";
import type {
  NativeSitePublicationRecords,
  SitePublicationAuthorization,
  SitePublicationRecords,
  SitePublicationWorkflowRecords,
} from "./site-storage-port.js";
import { requireSynchronousPublicationValue } from "./synchronous-guard.js";
import type { PublicationConnections, PublicationSources } from "./ports.js";
import { digest, publicationRequest, verifiedArtifact } from "./validation.js";
/** Preparation freezes content only. Publishing requires a separate, explicit command against that plan. */
export class SitePublicationWorkflows {
  private captures = 0;
  constructor(
    private readonly sources: PublicationSources<void | Promise<void>>,
    private readonly connections: AwaitableStore<PublicationConnections>,
    private readonly store: SitePublicationWorkflowRecords,
    private readonly wake: () => void,
  ) {}
  async list(ownerId: string, spaceId: string, projectId?: string) {
    const access = await this.sources.authorize(spaceId, projectId);
    return mapMetadata(access.assertCurrent(), () => this.store.list(ownerId, spaceId, projectId));
  }
  async detail(ownerId: string, id: string) {
    const record = await this.store.owned(ownerId, id);
    const access = await this.sources.authorize(record.plan.spaceId, record.plan.sourceProjectId);
    return mapMetadata(access.assertCurrent(), () => this.store.owned(ownerId, id));
  }
  private destination(owner: string, id: string, checkOnly = false) {
    return mapMetadata(this.connections.owned(owner, id), (destination) =>
      mapMetadata(checkOnly ? undefined : this.connections.assertReady(owner, id), () => destination),
    );
  }
  async prepare(ownerId: string, value: unknown) {
    const request = publicationRequest(value),
      previous = await this.store.existing(ownerId, request);
    if (previous) return await this.detail(ownerId, previous.plan.id);
    if (this.captures >= 2) throw new DeliveryError("busy", 429);
    this.captures++;
    try {
      const { connection, targetPath, snapshot } = await mapMetadata(
        this.destination(ownerId, request.connectionId),
        ({ connection, targetPath }) => {
          if (!connection.enabled || connection.version !== request.connectionVersion)
            throw new DeliveryError("connectionChanged", 409);
          return this.sources
            .capture(request.buildId, ownerId)
            .then((snapshot) => ({ connection, targetPath, snapshot }));
        },
      );
      if (connection.projectId !== snapshot.projectId || request.projectId !== snapshot.sourceProjectId)
        throw new DeliveryError("notFound", 404);
      if (connection.publicUrl !== snapshot.build.site.url + snapshot.build.site.basePath)
        throw new DeliveryError("siteUrlMismatch", 409);
      const artifact = verifiedArtifact(snapshot.artifact),
        now = Date.now();
      const fingerprint = digest(
        JSON.stringify({
          request,
          build: snapshot.build,
          ...(snapshot.sourceProjectId === undefined ? {} : { sourceProjectId: snapshot.sourceProjectId }),
          connection,
          files: artifact.files.map(({ path, sha256 }) => ({ path, sha256 })),
        }),
      );
      const plan: SitePublicationPlan = {
        ...request,
        projectId: snapshot.projectId,
        ...(snapshot.sourceProjectId === undefined ? {} : { sourceProjectId: snapshot.sourceProjectId }),
        spaceId: snapshot.spaceId,
        build: snapshot.build,
        connection,
        fingerprint,
        fileCount: artifact.files.length,
        outputBytes: artifact.bytes,
        servedPath: targetPath + "/current",
        createdAt: now,
        expiresAt: now + 86400000,
      };
      const assertCurrent = await this.assertExecutable(ownerId, plan);
      return await this.store.prepare(ownerId, request, plan, artifact, assertCurrent);
    } finally {
      this.captures--;
    }
  }
  async assertExecutable(
    ownerId: string,
    plan: SitePublicationPlan,
    checkOnly = false,
  ): Promise<SitePublicationAuthorization> {
    const access = await this.sources.authorize(plan.spaceId, plan.sourceProjectId);
    const assertCurrent = () =>
      mapMetadata(access.assertCurrent(), () =>
        mapMetadata(
          this.destination(ownerId, plan.connectionId, checkOnly),
          ({ connection, targetPath, capabilities }) => {
            if (
              (!checkOnly && (!connection.enabled || connection.version !== plan.connectionVersion)) ||
              connection.projectId !== plan.projectId ||
              (plan.sourceProjectId !== undefined && plan.sourceProjectId !== plan.projectId) ||
              targetPath + "/current" !== plan.servedPath
            )
              throw new DeliveryError("connectionChanged", 409);
            const isLocalDestination = capabilities
              ? capabilities.localDestination === true
              : connection.connector === "local-site";
            if (isLocalDestination) return access.assertDestination(targetPath);
          },
        ),
      );
    await assertCurrent();
    return assertCurrent;
  }
  private wakeAfterCommit<T>(commit: T | Promise<T>) {
    return mapMetadata(commit, (record) => {
      this.wake();
      return record;
    });
  }
  async publish(ownerId: string, id: string, fingerprint: string) {
    const record = await this.store.owned(ownerId, id);
    if (record.plan.fingerprint !== fingerprint) throw new DeliveryError("conflict", 409);
    if (["queued", "running", "published"].includes(record.job.phase)) {
      const current = await this.detail(ownerId, id);
      this.wake();
      return current;
    }
    // The repository rechecks source and connection ownership at its write boundary.
    const assertCurrent = await this.assertExecutable(ownerId, record.plan);
    return this.wakeAfterCommit(this.store.queue(ownerId, id, assertCurrent));
  }
  async cancel(ownerId: string, id: string) {
    const { plan } = await this.store.owned(ownerId, id),
      access = await this.sources.authorize(plan.spaceId, plan.sourceProjectId);
    return await this.store.cancel(ownerId, id, () => access.assertCurrent());
  }
  async reconcile(ownerId: string, id: string) {
    const record = await this.store.owned(ownerId, id),
      assertCurrent = await this.assertExecutable(ownerId, record.plan, true);
    return this.wakeAfterCommit(this.store.reconcile(ownerId, id, assertCurrent));
  }
  async recover(ownerId: string, id: string, fingerprint: string) {
    const record = await this.store.owned(ownerId, id);
    if (record.plan.fingerprint !== fingerprint) throw new DeliveryError("conflict", 409);
    const destination = await this.destination(ownerId, record.plan.connectionId, true);
    const supportsRemoteRecovery = destination.capabilities
      ? destination.capabilities.remoteRecovery === true
      : record.plan.connection.connector === "sftp-site";
    if (!supportsRemoteRecovery) throw new DeliveryError("conflict", 409);
    const assertCurrent = await this.assertExecutable(ownerId, record.plan, true);
    return this.wakeAfterCommit(this.store.reconcile(ownerId, id, assertCurrent, true));
  }
}

function sqlitePublicationStore(store: SitePublicationRecords): SitePublicationWorkflowRecords {
  return {
    owned: (owner, id) => store.owned(owner, id),
    existing: (owner, request) => store.existing(owner, request),
    list: (owner, space, project) => store.list(owner, space, project),
    prepare(owner, request, plan, artifact, authorize) {
      requireSynchronousPublicationValue(authorize());
      store.expire();
      return store.prepare(owner, request, plan, artifact);
    },
    queue: (owner, id, authorize) => store.queue(owner, id, () => requireSynchronousPublicationValue(authorize())),
    cancel: (owner, id, authorize) => store.cancel(owner, id, () => requireSynchronousPublicationValue(authorize())),
    reconcile: (owner, id, authorize, cleanup) =>
      store.reconcile(owner, id, () => requireSynchronousPublicationValue(authorize()), cleanup),
  };
}

export function nativePublicationStore(store: NativeSitePublicationRecords): SitePublicationWorkflowRecords {
  return {
    owned: (owner, id) => store.owned(owner, id),
    existing: (owner, request) => store.existing(owner, request),
    list: (owner, space, project) => store.list(owner, space, project),
    async prepare(owner, request, plan, artifact, authorize) {
      await store.expire();
      return store.prepare(owner, request, plan, artifact, authorize);
    },
    queue: (owner, id, authorize) => store.queue(owner, id, authorize),
    cancel: (owner, id, authorize) => store.cancel(owner, id, authorize),
    reconcile: (owner, id, authorize, cleanup) => store.reconcile(owner, id, authorize, cleanup),
  };
}

export class PublicationService extends SitePublicationWorkflows {
  constructor(
    sources: PublicationSources,
    connections: PublicationConnections,
    store: SitePublicationRecords,
    wake: () => void,
  ) {
    super(sources, connections, sqlitePublicationStore(store), wake);
  }

  override async assertExecutable(owner: string, plan: SitePublicationPlan, checkOnly?: boolean) {
    const assertCurrent = await super.assertExecutable(owner, plan, checkOnly);
    return () => requireSynchronousPublicationValue(assertCurrent());
  }
}
