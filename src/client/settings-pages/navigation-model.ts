import type { MessageId } from "../../shared/i18n/messages.js";

interface PageDefinition {
  title: MessageId;
  rows?: readonly (readonly [MessageId, MessageId])[];
}

const pages = {
  security: { title: "settings.securityTitle" },
  users: { title: "users.title" },
  "encryption-keys": { title: "settings.encryptionKeys" },
  "general-settings": { title: "settings.preferences" },
  appearance: {
    title: "creative.appearance",
    rows: [
      ["common.theme", "common.system"],
      ["common.language", "common.systemDefault"],
      ["common.interfaceScale", "common.default"],
    ],
  },
  "publishing-styles": { title: "plugins.stylesTitle" },
  templates: { title: "templates.title" },
  agent: { title: "harness.title" },
  "media-executors": { title: "creation.mediaSettings" },
  "ssh-public-key": { title: "connectors.containerKey" },
  credentials: { title: "creation.credentialSettings" },
  profile: { title: "common.profile" },
  usage: { title: "common.usage" },
  storage: { title: "creative.storage" },
  "search-settings": { title: "search.settingsTitle" },
  bots: { title: "cli.botSettingsTitle" },
  "client-access": { title: "cli.title" },
  "memory-settings": { title: "projects.memory" },
  "keyboard-shortcuts": { title: "common.keyboardShortcuts" },
  "plugins-settings": {
    title: "creative.extensions",
    rows: [
      ["common.installedPlugins", "common.none"],
      ["common.pluginSources", "common.notConfigured"],
    ],
  },
  "skills-settings": { title: "common.skills", rows: [["common.installedSkills", "common.notConfigured"]] },
  "browser-use": {
    title: "common.browser",
    rows: [
      ["common.browserAccess", "common.notConfigured"],
      ["common.networkAccess", "common.inheritedFromPermissions"],
    ],
  },
  "computer-use": { title: "common.computerUse2", rows: [["common.computerUse2", "common.notConfigured"]] },
  connections: { title: "common.connections", rows: [["common.connectedServices", "common.none"]] },
  "cloud-settings": {
    title: "common.cloudPreferences",
    rows: [
      ["common.diffView", "common.unified"],
      ["common.branchFormat", "common.default"],
    ],
  },
  "cloud-environments": { title: "common.cloudEnvironments", rows: [["common.environments", "common.none"]] },
  "code-review": { title: "common.codeReview", rows: [["common.reviewInstructions", "common.notConfigured"]] },
  "git-settings": { title: "common.git", rows: [["common.gitIntegration", "common.systemDefault"]] },
  "hooks-settings": { title: "common.hooks", rows: [["common.configuredHooks", "common.none"]] },
  worktrees: { title: "common.worktrees", rows: [["common.worktreeBehavior", "common.default"]] },
  "data-controls": { title: "common.archivedChats", rows: [["common.archivedChats", "common.none"]] },
} satisfies Record<string, PageDefinition>;

export type SettingsPage = keyof typeof pages;
export const defaultSettingsPage: SettingsPage = "general-settings";
const aliases: Readonly<Record<string, SettingsPage>> = {
  "bot-tasks": "bots",
  general: "general-settings",
  account: "profile",
  keyboard: "keyboard-shortcuts",
};
const redirects: Partial<Record<SettingsPage, string>> = {
  templates: "/skills/writing",
  "skills-settings": "/skills/writing",
  "publishing-styles": "/publish",
  connections: "/connections",
};
const memberNavigation = new Set<string>([
  "general-settings",
  "users",
  "encryption-keys",
  "media-executors",
  "credentials",
]);
const preferenceSections: Partial<Record<SettingsPage, string>> = {
  appearance: "appearance",
  "keyboard-shortcuts": "shortcuts",
};
const builtInContent = new Set<SettingsPage>([
  "general-settings",
  "profile",
  "keyboard-shortcuts",
  "appearance",
  "storage",
]);

export function isSettingsPage(page: string | undefined): page is SettingsPage {
  return page !== undefined && Object.hasOwn(pages, page);
}

export function normalizeSettingsPage(page: string = defaultSettingsPage): SettingsPage {
  if (Object.hasOwn(aliases, page)) return aliases[page]!;
  return isSettingsPage(page) ? page : defaultSettingsPage;
}

export function settingsRoutePage(pathname = location.pathname): SettingsPage | null {
  const match = pathname.match(/^\/settings(?:\/([^/]+))?\/?$/);
  return match ? normalizeSettingsPage(match[1]) : null;
}

/** The close action targets the saved application route, not an assumed browser-history entry. */
export function settingsReturnDestination(value: unknown, origin = location.origin) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/workspace";
  try {
    const url = new URL(value, origin);
    if (url.origin === origin && !settingsRoutePage(url.pathname)) return url.pathname + url.search + url.hash;
  } catch {}
  return "/workspace";
}

export function settingsDestination(page: SettingsPage, project?: string | null) {
  return `/settings/${page}${page === "memory-settings" && project ? "?" + new URLSearchParams({ project }) : ""}`;
}

export function settingsRedirect(page: string) {
  return isSettingsPage(page) ? redirects[page] : undefined;
}

export function settingsDefinition(page: SettingsPage): PageDefinition {
  return pages[page];
}

export function canShowSettingsLink(page: string | undefined, member: boolean) {
  return !member || (page !== undefined && memberNavigation.has(page));
}

export function settingsProjection(requested: string, member: boolean, hasView: (page: SettingsPage) => boolean) {
  const permitted =
    !member || memberNavigation.has(requested) || requested === "appearance" || requested === "keyboard-shortcuts";
  const selected = permitted ? normalizeSettingsPage(requested) : "users";
  const preference = preferenceSections[selected];
  const visible = preference ? defaultSettingsPage : selected;
  const content = builtInContent.has(visible) || hasView(visible) ? visible : "placeholder";
  return { selected, preference, visible, content };
}
