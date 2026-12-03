import { isMetadataPending } from "../../shared/async-value.js";
import { DeliveryError } from "./errors.js";

/** A SQLite mutation cannot commit with an unsettled guard. */
export function requireSynchronousPublicationValue<T>(value: T | Promise<T>): T {
  if (!isMetadataPending(value)) return value;
  void Promise.resolve(value).catch(() => undefined);
  throw new DeliveryError("unavailable", 503);
}
