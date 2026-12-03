export const databaseIdentifier = (id: string) =>
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);

export interface DatabaseHostRecoveryMarker {
  operationId: string;
  secret: string;
}
export const recoveryCapability = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
