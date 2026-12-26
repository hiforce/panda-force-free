import { createLazySettingsPage } from "../settings-pages/lazy.js";
import { createSettingsPanel } from "../settings-pages/shell.js";
import { createExtensionSettings } from "../creative/extensions.js";
import { findElement, requireElement } from "../core/dom.js";
import { mountMemoryLanguage } from "../project-memory/memory-language.js";
import type { PanelsPort, SettingsPort } from "../contracts/shell-ports.js";
import type { FeatureOptions } from "./ports.js";

type Options = FeatureOptions<"state" | "t" | "shortPath", "models", "settings"> & {
  openUsageSummary: PanelsPort["openUsageSummary"];
};

export function assembleSettings({ t, shortPath, modelsPort, openUsageSummary, state }: Options): SettingsPort {
  return createSettingsPanel({
    t,
    identity: () => globalThis.__pandaForceIdentity,
    projectLabel: () =>
      state.projectless
        ? t("settings.noProject")
        : shortPath(state.active?.cwd || findElement("#projectPath")?.textContent || undefined),
    openUsageSummary,
    syncPermissionSettings: () => modelsPort.syncPermissionSettings(),
    mountPreferences: (signal) => {
      const host = requireElement("[data-memory-system-language]");
      const mount = () => mountMemoryLanguage(host, t, signal);
      if (typeof IntersectionObserver === "undefined") return mount();
      const observer = new IntersectionObserver(
        (entries) => {
          if (signal.aborted || !entries.some((e) => e.isIntersecting)) return;
          observer.disconnect();
          mount();
        },
        { rootMargin: "160px" },
      );
      signal.addEventListener("abort", () => observer.disconnect(), { once: true });
      observer.observe(host);
    },
    pageViews: {
      security: createLazySettingsPage(t, "security"),
      agent: createLazySettingsPage(t, "harness"),
      "media-executors": createLazySettingsPage(t, "mediaExecutors"),
      "ssh-public-key": createLazySettingsPage(t, "containerKey"),
      credentials: createLazySettingsPage(t, "credentials"),
      users: createLazySettingsPage(t, "users"),
      "encryption-keys": createLazySettingsPage(t, "encryptionKeys"),
      "plugins-settings": createExtensionSettings(t),
      "search-settings": createLazySettingsPage(t, "search"),
      storage: createLazySettingsPage(t, "storage"),
      bots: createLazySettingsPage(t, "bots"),
      "client-access": createLazySettingsPage(t, "clients"),
      "memory-settings": createLazySettingsPage(t, "memory"),
    },
  });
}
