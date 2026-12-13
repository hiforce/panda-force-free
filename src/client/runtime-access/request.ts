import { requestJson } from "../core/http-json.js";
import { errorText } from "../i18n/index.js";
import type { Translate } from "../../shared/i18n/messages.js";

/** Retain the localized response and delivery semantics for runtimes, executors and memory services. */
export function runtimeRequest(t: Translate) {
  return async function api<T>(
    path: string,
    method = "GET",
    body?: unknown,
    signal?: AbortSignal,
    mutationMayHaveCommitted = false,
  ): Promise<T> {
    try {
      return await requestJson<T>(path, {
        method,
        cache: "no-store",
        signal: signal ?? AbortSignal.timeout(30000),
        body,
        error: (status, value) =>
          Object.assign(new Error(errorText(value, t, "harness.errorUnavailable")), {
            status,
            code: typeof value === "object" && value && "code" in value ? value.code : "unavailable",
            deliveryUncertain:
              typeof value === "object" && value && "code" in value && value.code === "deliveryUncertain",
            harnessResponse: true,
          }),
      });
    } catch (error) {
      // DOMException.code is numeric even for transport timeouts. It is not a service error code.
      if (error instanceof Error && error.name === "TimeoutError") {
        if (mutationMayHaveCommitted || method !== "GET")
          throw Object.assign(new Error(t("harness.errorDeliveryUncertain")), { deliveryUncertain: true });
        throw Object.assign(
          new Error(
            t("errors.engineRequestTimedOut", {
              operation: path.split("?")[0] === "/api/personal/harness/conversations" ? "thread/list" : "GET",
            }),
          ),
          { code: "timeout" },
        );
      }
      if (error instanceof Error && ("harnessResponse" in error || (!mutationMayHaveCommitted && "code" in error)))
        throw error;
      if (mutationMayHaveCommitted)
        throw Object.assign(new Error(t("harness.errorDeliveryUncertain")), { deliveryUncertain: true });
      throw Object.assign(new Error(t("harness.errorUnavailable")), { code: "unavailable" });
    }
  };
}
