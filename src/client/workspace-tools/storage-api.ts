import { isRecord } from "../../shared/records.js";
import type { OriginalStorageCredentials } from "../../shared/storage/contracts.js";
import type { RegisteredStorageConnection } from "../../shared/storage/connection-catalog.js";
import { listStorageConnections, storageRequest } from "../storage-connections/request.js";

export const storageConnectionsApi = {
  list: listStorageConnections,
  async rotate(input: {
    id: string;
    operationId: string;
    credentialRevision: number;
    credentials: OriginalStorageCredentials;
  }): Promise<{ saved: boolean }> {
    return storageRequest(
      { action: "rotate", ...input },
      undefined,
      (value) => isRecord(value) && value.saved === true,
    );
  },
  async add(
    input: Record<string, FormDataEntryValue | boolean>,
  ): Promise<{ connection?: RegisteredStorageConnection; authorizationUrl?: string }> {
    return storageRequest(input);
  },
};
