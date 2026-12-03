import { HarnessError } from "../../shared/harness/contracts.js";
import { errorCode } from "../../shared/errors.js";
import { respondJson } from "./respond.js";
import type { RouteContext } from "./router.js";

export function respondHarnessRouteError({ res }: RouteContext, error: unknown) {
  const known =
    error instanceof HarnessError
      ? error
      : errorCode(error) === "identityRequired"
        ? new HarnessError("forbidden", 403)
        : new HarnessError("unavailable", 503);
  const messageId = "harness.error" + known.code[0]!.toUpperCase() + known.code.slice(1);
  respondJson(res, known.status, { error: messageId, messageId, code: known.code });
}
