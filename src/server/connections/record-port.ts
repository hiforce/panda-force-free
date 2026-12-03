import type { ConnectionInput, PublicationConnection } from "../../shared/connections/contracts.js";

export interface OwnedConnection {
  ownerId: string;
  targetPath: string;
  connection: PublicationConnection;
}

export interface ConnectionRecords {
  get(id: string): OwnedConnection;
  list(ownerId: string, projectId: string): PublicationConnection[];
  existing(ownerId: string, input: ConnectionInput): PublicationConnection | null;
  create(ownerId: string, input: ConnectionInput, targetPath: string): PublicationConnection;
  update(
    ownerId: string,
    id: string,
    version: number,
    changes: Pick<PublicationConnection, "name" | "enabled" | "publicUrl">,
  ): PublicationConnection;
  changeCredential(
    ownerId: string,
    id: string,
    version: number,
    persist: () => { revision: number },
  ): PublicationConnection;
  replaceHostKey(ownerId: string, id: string, version: number, hostKey: string): PublicationConnection;
  completeTest(ownerId: string, id: string, version: number): PublicationConnection;
}
