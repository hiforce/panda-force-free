import { HttpJsonError, requestJson } from "../core/http-json.js";
import { errorText } from "../i18n/index.js";
import type { Translate } from "../../shared/i18n/messages.js";

export async function usersRequest<T>(
  t: Translate,
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  try {
    return await requestJson(path, {
      method,
      cache: "no-store",
      signal,
      body,
      error: (_status, payload) => new Error(errorText(payload, t, "users.unavailable")),
    });
  } catch (error) {
    if (error instanceof HttpJsonError) throw new Error(t("users.unavailable"), { cause: error });
    throw error;
  }
}
