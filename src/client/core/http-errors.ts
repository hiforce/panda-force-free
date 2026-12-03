// Browser entrypoints may compile this module separately. The shared symbols keep
// error classification stable while plain response payloads remain untrusted data.
const httpJsonError: unique symbol = Symbol.for("panda-force.http-json-error");
const packageRequestError: unique symbol = Symbol.for("panda-force.package-request-error");

function hasErrorBrand(value: unknown, brand: symbol): boolean {
  return value instanceof Error && Object.getOwnPropertyDescriptor(value, brand)?.value === true;
}

export class HttpJsonError extends Error {
  readonly [httpJsonError] = true;

  static override [Symbol.hasInstance](value: unknown) {
    return super[Symbol.hasInstance](value) || (this === HttpJsonError && hasErrorBrand(value, httpJsonError));
  }

  constructor(
    readonly status: number,
    readonly payload: unknown,
    readonly reason: "http" | "invalidResponse" = "http",
  ) {
    super(reason === "invalidResponse" ? "The response did not contain valid JSON" : "The request failed");
  }
}

export class PluginApiError extends Error {
  readonly [packageRequestError] = true;

  static override [Symbol.hasInstance](value: unknown) {
    return super[Symbol.hasInstance](value) || (this === PluginApiError && hasErrorBrand(value, packageRequestError));
  }

  constructor(
    readonly status: number,
    readonly payload: unknown,
  ) {
    super("Package request failed");
  }
}
