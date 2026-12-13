export type ConnectorErrorCode =
  | "invalidInput"
  | "gitUsername"
  | "gitScope"
  | "gitAddress"
  | "dirtyTree"
  | "branchConflict"
  | "gitToken"
  | "gitEndpoint"
  | "originMismatch"
  | "forbidden"
  | "notFound"
  | "conflict"
  | "credentialRequired"
  | "disabled"
  | "unverified"
  | "verificationFailed"
  | "hostKeyMismatch"
  | "unavailable"
  | "workspaceUnavailable"
  | "workspaceOriginMismatch";

export class ConnectorError extends Error {
  constructor(
    readonly code: ConnectorErrorCode,
    readonly status = code === "forbidden"
      ? 403
      : code === "notFound"
        ? 404
        : ["conflict", "disabled", "unverified", "credentialRequired"].includes(code)
          ? 409
          : code === "unavailable"
            ? 503
            : 400,
  ) {
    super(code);
  }
}
