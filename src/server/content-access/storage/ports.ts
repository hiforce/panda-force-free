import type { ContentAccessRole, ContentAccessMemberships, LegacyProjectOwnership } from "../contracts.js";
type Awaitable<T> = T | Promise<T>;

export interface ContentAccessGrant {
  owner: string;
  role: ContentAccessRole;
  updatedAt: number;
}

export interface ContentAccessRepository extends ContentAccessMemberships {
  revision(): Awaitable<number>;
  grants(project: string): Awaitable<{ revision: number; grants: ContentAccessGrant[] }>;
  set(
    actor: string,
    project: string,
    owner: string,
    role: ContentAccessRole | null,
    revision: number,
    now: number,
  ): Awaitable<{ revision: number; grants: ContentAccessGrant[] }>;
  legacyCreator?(project: string): Awaitable<string | null>;
  reserveCreator?(owner: string, project: string, now: number, members?: readonly string[]): Awaitable<void>;
  replaceMembers?(
    owner: string,
    project: string,
    members: readonly string[],
    revision: number,
    now: number,
    legacy?: LegacyProjectOwnership,
  ): Awaitable<void>;
}

export interface ContentAccessPersistence {
  store: ContentAccessRepository;
  // Synchronous reservations participate in the project catalog's transaction.
  catalogReservation?: {
    readonly active: boolean;
    reserveCreator(owner: string, project: string, now: number, members: readonly string[]): undefined;
  };
}
