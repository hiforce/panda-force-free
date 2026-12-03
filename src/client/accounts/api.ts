import { requestJson } from "../core/http-json.js";
import type {
  AccountAuthorization,
  SocialAccount,
  SocialAccountInput,
  SocialAccountUpdate,
} from "../../shared/connections/accounts.js";

export class AccountApiError extends Error {
  constructor(readonly payload: unknown) {
    super("Account connection request failed");
  }
}
function json<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return requestJson("/api/publication-accounts" + path, {
    method,
    body,
    signal,
    error: (_, payload) => new AccountApiError(payload),
  });
}
const query = (key: string, value: string) => "?" + new URLSearchParams({ [key]: value });
export const accountsApi = {
  list: (project: string, signal?: AbortSignal) =>
    json<{ accounts: SocialAccount[] }>(query("project", project), "GET", undefined, signal),
  detail: (id: string) => json<{ account: SocialAccount }>("/detail" + query("id", id)),
  create: (input: SocialAccountInput) => json<{ account: SocialAccount }>("", "POST", input),
  update: (id: string, input: SocialAccountUpdate) =>
    json<{ account: SocialAccount }>("/detail" + query("id", id), "PUT", input),
  authorize: (id: string, version: number) =>
    json<{ authorization: AccountAuthorization & { url: string } }>("/authorize", "POST", { id, version }),
  disconnect: (id: string, version: number) => json<{ account: SocialAccount }>("/disconnect", "POST", { id, version }),
};
