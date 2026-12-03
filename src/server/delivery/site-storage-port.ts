import type { AsyncStore, AwaitableStore } from "../../shared/async-store.js";
import type { BuildArtifact } from "../../shared/builds/contracts.js";
import type {
  PublicationReceipt,
  SitePublication,
  SitePublicationPlan,
  SitePublicationRequest,
} from "../../shared/delivery/contracts.js";
import type { PublicationLease } from "./storage/lease-contract.js";

export interface SitePublicationRecords {
  owned(ownerId: string, id: string): SitePublication;
  existing(ownerId: string, request: SitePublicationRequest): SitePublication | null;
  prepare(
    ownerId: string,
    request: SitePublicationRequest,
    plan: SitePublicationPlan,
    artifact: BuildArtifact,
  ): SitePublication;
  list(ownerId: string, spaceId: string, projectId?: string): SitePublication[];
  queue(ownerId: string, id: string, authorize: (plan: SitePublicationPlan) => void): SitePublication;
  cancel(ownerId: string, id: string, authorize: () => void): SitePublication;
  reconcile(ownerId: string, id: string, authorize: () => void, cleanup?: boolean): SitePublication;
  expire(): void;
}

export interface SitePublicationJobs {
  get(id: string): SitePublication;
  owner(id: string): string;
  expire(): void;
  acquire(): PublicationLease | null;
  guard<T>(lease: PublicationLease, operation: () => T): T;
  step(lease: PublicationLease, step: "staging" | "activating"): void;
  remoteIntent(lease: PublicationLease, operation: string): number;
  remoteAcknowledged(lease: PublicationLease, id: number): void;
  snapshot(id: string): BuildArtifact;
  finish(
    lease: PublicationLease,
    phase: "published" | "failed" | "needsAttention",
    receipt: PublicationReceipt | null,
    error: string | null,
  ): SitePublication;
}

export interface NativeSitePublicationRecords extends Omit<AsyncStore<SitePublicationRecords>, "prepare"> {
  prepare(
    ownerId: string,
    request: SitePublicationRequest,
    plan: SitePublicationPlan,
    artifact: BuildArtifact,
    authorize: () => void | Promise<void>,
  ): Promise<SitePublication>;
}

export interface NativeSitePublicationJobs extends Omit<AsyncStore<SitePublicationJobs>, "guard"> {
  guard<T>(lease: PublicationLease, operation: () => T | Promise<T>): Promise<T>;
  releaseLease(lease: PublicationLease): Promise<void>;
}

export type SitePublicationAuthorization = () => void | Promise<void>;

/** The adapter preserves native reauthorization and transaction semantics at each write. */
export interface SitePublicationWorkflowRecords extends AwaitableStore<
  Pick<SitePublicationRecords, "owned" | "existing" | "list">
> {
  prepare(
    ownerId: string,
    request: SitePublicationRequest,
    plan: SitePublicationPlan,
    artifact: BuildArtifact,
    authorize: SitePublicationAuthorization,
  ): SitePublication | Promise<SitePublication>;
  queue(
    ownerId: string,
    id: string,
    authorize: SitePublicationAuthorization,
  ): SitePublication | Promise<SitePublication>;
  cancel(
    ownerId: string,
    id: string,
    authorize: SitePublicationAuthorization,
  ): SitePublication | Promise<SitePublication>;
  reconcile(
    ownerId: string,
    id: string,
    authorize: SitePublicationAuthorization,
    cleanup?: boolean,
  ): SitePublication | Promise<SitePublication>;
}
