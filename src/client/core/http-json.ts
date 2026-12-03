import { isRecord } from "../../shared/records.js";
import { request } from "./http-client.js";

import { HttpJsonError, PluginApiError } from "./http-errors.js";

export { HttpJsonError } from "./http-errors.js";

/** Identify an HTTP failure with a structured JSON envelope for explicit recovery. */
export function hasJsonErrorStatus(error: unknown, status: number): error is HttpJsonError {
  return (
    error instanceof HttpJsonError && error.status === status && error.reason === "http" && isRecord(error.payload)
  );
}

type HttpErrorFactory = (status: number, payload: unknown) => Error;
const httpError: HttpErrorFactory = (status, payload) => new HttpJsonError(status, payload);
type InvalidJsonErrorFactory = (status: number) => Error;
const invalidJson: InvalidJsonErrorFactory = (status) => new HttpJsonError(status, null, "invalidResponse");

/** Decode the body for protocols that interpret HTTP status separately. */
export async function decodeJsonResponse<T>(
  response: Response,
  invalidResponse: InvalidJsonErrorFactory = invalidJson,
): Promise<T> {
  // Read outside the parse guard so abort and transfer errors keep their original identity.
  const body = await response.text();
  try {
    return JSON.parse(body) as T;
  } catch {
    throw invalidResponse(response.status);
  }
}

/** Read an API response and retain the HTTP status without exposing gateway HTML. */
export async function readJsonResponse<T>(
  response: Response,
  error: HttpErrorFactory = httpError,
  invalidResponse?: InvalidJsonErrorFactory,
): Promise<T> {
  const payload = await decodeJsonResponse<T>(response, invalidResponse);
  if (!response.ok) throw error(response.status, payload);
  return payload;
}

/** Check an API download or stream without consuming a successful response body. */
export async function requireOkResponse(response: Response, error?: HttpErrorFactory): Promise<void> {
  if (!response.ok) await readJsonResponse<never>(response, error);
}

function appendQuery(input: string | URL, query: URLSearchParams) {
  const target = String(input),
    hash = target.indexOf("#"),
    path = hash === -1 ? target : target.slice(0, hash),
    fragment = hash === -1 ? "" : target.slice(hash);
  return path + (path.includes("?") ? "&" : "?") + query.toString() + fragment;
}

interface HttpJsonPolicy {
  method?: string;
  cache?: RequestCache;
  timeoutMs?: number;
  error?: HttpErrorFactory;
  invalidResponse?: InvalidJsonErrorFactory;
}

type HttpJsonOptions = Omit<RequestInit, "body"> &
  HttpJsonPolicy & {
    query?: URLSearchParams;
    validate?: (value: unknown) => boolean;
  } & ({ body?: unknown; rawBody?: never } | { body?: never; rawBody: BodyInit });

/** Use the application request transport so browser authentication and cancellation remain shared. */
export async function requestJson<T>(
  input: string | URL,
  { body, rawBody, error, invalidResponse = invalidJson, query, validate, timeoutMs, ...options }: HttpJsonOptions = {},
): Promise<T> {
  const headers = new Headers(options.headers);
  if (body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
  const deadline = timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
  const signal =
    deadline && options.signal ? AbortSignal.any([options.signal, deadline]) : (deadline ?? options.signal);
  const response = await request(query?.size ? appendQuery(input, query) : input, {
    ...options,
    headers,
    signal,
    body: rawBody ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const result = await readJsonResponse<T>(response, error, invalidResponse);
  if (validate && !validate(result)) throw invalidResponse(response.status);
  return result;
}

/** Configure a feature's request policy while keeping transport and decoding in one place. */
export function createJsonRequester({
  base = "",
  onWrite,
  ...policy
}: HttpJsonPolicy & { base?: string; onWrite?: () => void } = {}) {
  return async function <T>(path: string, options: HttpJsonOptions = {}): Promise<T> {
    const requestOptions = { ...policy, ...options };
    const value = await requestJson<T>(base + path, requestOptions);
    const method = requestOptions.method?.toUpperCase();
    if (method && method !== "GET" && method !== "HEAD" && method !== "OPTIONS") onWrite?.();
    return value;
  };
}

/** Package, skill and template APIs share one structured recovery envelope. */
export function requestPluginJson<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return requestJson(path, {
    method,
    signal,
    body,
    error: (status, payload) => new PluginApiError(status, payload),
  });
}
