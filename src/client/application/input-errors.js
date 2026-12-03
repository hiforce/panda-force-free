// @ts-check
import {
  BRIDGE_NOT_DISPATCHED,
  CLUSTER_DELIVERY_UNCERTAIN,
  INPUT_PREPARATION_DISCONNECTED,
  INPUT_PREPARATION_TIMEOUT,
  nativeConnectionLost,
  threadInputErrorMessage,
} from "../../shared/bridge-errors.js";
import { errorCode, errorMessage, isTransportSwitch } from "../../shared/errors.js";
import { isRecord } from "../../shared/records.js";

/** @param {unknown} error @param {boolean} dispatched */
export function deliveryIsUncertain(error, dispatched) {
  if (!dispatched) return false;
  const code = errorCode(error);
  if (code === BRIDGE_NOT_DISPATCHED || code === INPUT_PREPARATION_TIMEOUT || code === INPUT_PREPARATION_DISCONNECTED)
    return false;
  if (code === "bridge_timeout" || code === CLUSTER_DELIVERY_UNCERTAIN || nativeConnectionLost(code)) return true;
  const fields = isRecord(error) ? error : {};
  // Keep the text fallback for older engines that have no stable error code.
  return Boolean(
    fields.deliveryUncertain ||
    fields.silentTransportSwitch ||
    error instanceof TypeError ||
    fields.name === "AbortError" ||
    (typeof fields.message === "string" && /timed out|app-server exited/i.test(fields.message)),
  );
}

/** @param {unknown} error @param {boolean} uncertain @param {string | null} id
 * @param {import("../../shared/i18n/messages.js").Translate} t
 */
export function submissionFailureNotice(error, uncertain, id, t) {
  const code = errorCode(error);
  const notDispatched = connectionInterruptedNotice(code, t);
  if (notDispatched) return { message: notDispatched };
  if (isTransportSwitch(error)) return null;
  if (uncertain) return { message: t("workbench.deliveryUnconfirmed"), key: id ?? undefined };
  if (code === INPUT_PREPARATION_TIMEOUT) return { message: t("errors.messageNotSentPreparationTimeout") };
  if (code === INPUT_PREPARATION_DISCONNECTED || code === "bridge_network_error")
    return { message: t("errors.messageNotSentConnectionInterrupted") };
  return { message: threadInputErrorMessage(error) };
}

/** @param {string} code @param {import("../../shared/i18n/messages.js").Translate} t */
function connectionInterruptedNotice(code, t) {
  if (code === BRIDGE_NOT_DISPATCHED) return t("errors.messageNotSentConnectionInterrupted");
}

/** @param {unknown} error @param {import("../../shared/i18n/messages.js").Translate} t */
export function queueFailureNotice(error, t) {
  return connectionInterruptedNotice(errorCode(error), t) || errorMessage(error) || t("composer.queueFailed");
}
