import type { PublicAccount } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { SettingsPort } from "../contracts/features.js";
import type { StateWriter } from "../contracts/ownership.js";
import type { DomLookup } from "../contracts/platform.js";
import { requestJson } from "../core/http-json.js";
import { localizeText, setOpaqueText } from "../i18n/index.js";
import { createLatestRequestGate } from "../core/request-generation.js";
interface AccountViewOptions {
  $: DomLookup;
  t: Translate;
  filterSettingsNavigation: SettingsPort["filterSettingsNavigation"];
  syncPermissionSettings(): void;
  syncPermissionControl(): void;
  mutations: StateWriter<"account">;
}

/**
 * Account identity surfaces: /api/account loading with a latest-request gate,
 * and the model account identity and available actions in settings.
 */
export function createAccountView({
  $,
  t,
  filterSettingsNavigation,
  syncPermissionSettings,
  syncPermissionControl,
  mutations,
}: AccountViewOptions) {
  const accountRequestGate = createLatestRequestGate();
  async function loadAccount(refresh = false) {
    const requestId = accountRequestGate.next();
    try {
      const account = await requestJson<PublicAccount>(`/api/account${refresh ? "?refresh=1" : ""}`, {
        cache: "no-store",
      });
      if (!accountRequestGate.isCurrent(requestId)) return;
      mutations.set("account", account);
      renderAccount(account);
    } catch {
      if (accountRequestGate.isCurrent(requestId))
        renderAccount({ displayName: null, avatarUrl: null, planType: null, initials: "?" });
    }
  }
  function renderAccount(account: PublicAccount | null) {
    mutations.set("account", account);
    const displayName = account?.displayName?.trim() || t("common.settings"),
      initials = account?.initials?.trim() || "?",
      type = account?.type || "unknown",
      plan = account?.planType
        ? `${account.planType.charAt(0).toUpperCase()}${account.planType.slice(1)} plan`
        : type === "apiKey"
          ? t("workbench.apiKeyMode")
          : type === "amazonBedrock"
            ? "Amazon Bedrock"
            : "";
    if (type !== "unknown" && account?.displayName?.trim()) setOpaqueText($("#settingsAccountName"), displayName);
    else localizeText($("#settingsAccountName"), "common.settings", undefined, t);
    setOpaqueText($("#settingsAccountMeta"), plan || t("common.codexModelAccount"));
    const avatar = $("#settingsAccountAvatar");
    const avatarUrl =
      type === "chatgpt" &&
      typeof account?.avatarUrl === "string" &&
      account.avatarUrl.startsWith("/api/account/avatar")
        ? account.avatarUrl
        : "";
    avatar.dataset.imageUrl = avatarUrl;
    avatar.className = "account-avatar account-initials";
    setOpaqueText(avatar, initials);
    if (avatarUrl) {
      const image = new Image();
      image.alt = "";
      image.src = `${avatarUrl}?v=${Date.now()}`;
      image.onload = () => {
        if (avatar.dataset.imageUrl !== avatarUrl) return;
        avatar.className = "account-avatar";
        avatar.replaceChildren(image);
      };
    }
    $("#settingsModelAccountActions").hidden = type !== "chatgpt";
    const accountSettingsPage = $('[data-settings-page="profile"]');
    if (accountSettingsPage) {
      accountSettingsPage.dataset.settingsAvailable = "true";
      filterSettingsNavigation($("#settingsSearch")?.value || "");
    }
    syncPermissionSettings();
    syncPermissionControl();
  }
  return { loadAccount, renderAccount };
}
