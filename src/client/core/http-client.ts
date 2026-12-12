import { reportDiagnostic } from "../../shared/diagnostics.js";

type AuthOptions = { force?: boolean };
type AuthObserver = (options?: AuthOptions) => unknown;
type Verify = (reason: string | null, reference: string | null) => Promise<boolean>;
interface HttpClientOptions {
  fetchImpl?: (input: RequestInfo | URL, options?: RequestInit) => Promise<Response>;
  origin?: () => string | undefined;
}

/** Authentication observation is explicit; the browser's fetch function is never replaced. */
export function createHttpClient({
  fetchImpl = (input, options) => globalThis.fetch(input, options),
  origin = () => globalThis.location?.origin,
}: HttpClientOptions = {}) {
  let verification: Verify | undefined, pending: Promise<boolean> | undefined;
  let authenticationHandler: AuthObserver | null = null;
  return {
    async request(input: RequestInfo | URL, options?: RequestInit) {
      const response = await fetchImpl(input, options);
      if (
        verification &&
        response.status === 428 &&
        response.headers.get("x-panda-step-up") === "required" &&
        origin() &&
        response.url &&
        new URL(response.url).origin === origin() &&
        !(input instanceof Request) &&
        !(options?.body instanceof ReadableStream)
      ) {
        pending ??= verification(
          response.headers.get("x-panda-step-up-reason"),
          response.headers.get("x-panda-step-up-reference"),
        ).finally(() => {
          pending = undefined;
        });
        if ((await pending) && !options?.signal?.aborted) return fetchImpl(input, options);
      }
      if (response.status === 401 && authenticationHandler) {
        const base = origin();
        if (!base) return response;
        const url = new URL(
          response.url || (typeof input === "object" && "url" in input ? input.url : String(input)),
          base,
        );
        if (url.origin === base) {
          const handler = authenticationHandler;
          void Promise.resolve()
            .then(() => {
              if (authenticationHandler === handler) return handler({ force: true });
            })
            .catch((error) => reportDiagnostic("authentication-observer", error));
        }
      }
      return response;
    },
    observeVerification(fn: Verify) {
      verification = fn;
      return () => {
        if (verification === fn) verification = undefined;
      };
    },
    observeAuthentication(handler: AuthObserver) {
      authenticationHandler = handler;
      return () => {
        if (authenticationHandler === handler) authenticationHandler = null;
      };
    },
    checkAuthentication(options?: AuthOptions) {
      return authenticationHandler?.(options);
    },
  };
}

const client = createHttpClient();
export const observeVerification = client.observeVerification;
export const request = client.request;
export const observeAuthentication = client.observeAuthentication;
export const checkAuthentication = client.checkAuthentication;
