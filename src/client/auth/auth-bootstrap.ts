import { showEmailOnboarding } from "../users/onboarding.js";
import { initializeDatabaseSetup } from "../database/bootstrap.js";
import { prepareInterfaceStyles } from "../startup/interface-styles.js";
import { errorMessage } from "../../shared/errors.js";
import { findElement, requireElement } from "../core/dom.js";
import { bindMessages, getBrowserI18n, localizeText, setOpaqueText } from "../i18n/index.js";
import { installPandaForceSession } from "./session.js";
import { applyThemePreference } from "../core/theme.js";
import { startStartupReads } from "../startup/reads.js";
import { getWorkspacePreparation } from "../startup/workspace-preparation.js";
import { mountRemoteConsole } from "../workspace-tools/remote-console.js";
import { remoteTerminalId } from "../../shared/workspace-tools/remote.js";
import { storageBrowserId } from "../../shared/workspace-tools/storage-browser.js";
import { PasswordGate } from "./password-gate.js";
import { browserSessionReady, readBrowserAuthStatus, type BrowserAuthStatus } from "./status.js";

applyThemePreference();
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyThemePreference());

const $ = requireElement;
const i18n = getBrowserI18n();
const t = i18n.t;

function dismissStartupScreen() {
  const screen = findElement("#startupScreen");
  if (screen) screen.hidden = true;
}

function showAuthFailure(message: string) {
  $("#passwordGate").hidden = false;
  dismissStartupScreen();
  $("#app").hidden = true;
  localizeText($("#passwordStep"), "auth.connectionUnavailable", undefined, t);
  localizeText($("#passwordTitle"), "auth.pleaseTryAgain", undefined, t);
  setOpaqueText($("#passwordDescription"), message);
  $("#passwordLoginForm").hidden = true;
  const retry = $("#authRetryButton");
  retry.hidden = false;
  retry.onclick = () => location.reload();
}

function loadWorkspaceStyles() {
  for (const href of ["/vendor/katex/katex.min.css", "/vendor/xterm/xterm.css"]) {
    if (findElement(`link[href="${href}"]`)) continue;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = href;
    document.head.append(link);
  }
}

async function mountSpecializedWorkspace(terminalId: string | null, browserId: string | null) {
  if (browserId) {
    const page = document.createElement("main");
    page.className = "storage-browser-page";
    document.body.append(page);
    const { mountStorageBrowser } = await import("../workspace-tools/storage-browser.js");
    mountStorageBrowser(page, browserId, t);
  } else if (terminalId) {
    const page = document.createElement("main");
    page.className = "remote-console-page";
    document.body.append(page);
    mountRemoteConsole(page, terminalId, t);
  }
}

function offerDatabaseSetupWhenReady(preparation: ReturnType<typeof getWorkspacePreparation>) {
  if (preparation.snapshot().dismissed) {
    void initializeDatabaseSetup(t);
    return;
  }
  const unsubscribe = preparation.subscribe(({ dismissed }) => {
    if (!dismissed) return;
    unsubscribe();
    void initializeDatabaseSetup(t);
  });
}

async function mountWorkspace() {
  const terminalId = remoteTerminalId(location.pathname);
  const browserId = storageBrowserId(location.pathname);
  const preparation = terminalId || browserId ? null : getWorkspacePreparation();
  if (preparation) {
    preparation.begin();
    startStartupReads();
  }
  if (!browserId) loadWorkspaceStyles();
  try {
    await prepareInterfaceStyles();
    dismissStartupScreen();
    if (terminalId || browserId) {
      await mountSpecializedWorkspace(terminalId, browserId);
      return;
    }
    $("#app").hidden = false;
    await import("/app.bundle.js");
    if (preparation) {
      preparation.complete("interface");
      offerDatabaseSetupWhenReady(preparation);
    }
  } catch (error) {
    preparation?.fail("interface");
    if ($("#app").hidden) showAuthFailure(t("errors.couldNotOpenTheWorkspacePleaseReload"));
    console.error("[panda-force] workspace interface could not be loaded", error);
  }
}

function installBrowserIdentity(status: BrowserAuthStatus) {
  globalThis.__pandaForceIdentity = status.identity || {};
  const identity =
    status.authMode +
    ":" +
    (status.identity?.id || status.identity?.username || "local") +
    (status.directoryScope ? ":" + status.directoryScope : "");
  globalThis.__pandaForceIdentityKey = identity;
  try {
    const previous = localStorage.getItem("panda-force-browser-identity");
    if (previous !== identity) {
      for (const key of Object.keys(localStorage))
        if (key.startsWith("panda-force-") && key !== "panda-force-locale") localStorage.removeItem(key);
    }
    localStorage.setItem("panda-force-browser-identity", identity);
  } catch {}
}

async function finish(status: BrowserAuthStatus) {
  installBrowserIdentity(status);
  $("#passwordGate").hidden = true;
  if (status.passwordRequired) installPandaForceSession(status, { translate: t, i18n });
  await mountWorkspace();
}

function onboardingMode(path: string, hash: string): Parameters<typeof showEmailOnboarding>[1] | undefined {
  switch (path) {
    case "/invite":
      return "invite";
    case "/verify-email":
      return "verify-email";
    case "/reset-password":
      return hash ? "reset-password" : "forgot";
    case "/reset-password/new":
      return "forgot";
  }
}

async function start() {
  let status: BrowserAuthStatus;
  try {
    [, status] = await Promise.all([i18n.ready, readBrowserAuthStatus(t)]);
    bindMessages(document);
  } catch (error) {
    showAuthFailure(errorMessage(error));
    return;
  }
  const onboarding = onboardingMode(location.pathname, location.hash);
  if (onboarding) {
    await showEmailOnboarding(t, onboarding);
    return;
  }
  if (browserSessionReady(status)) {
    await finish(status);
    return;
  }
  dismissStartupScreen();
  new PasswordGate(t, status, finish).open();
}

start().catch((error: unknown) => {
  console.error("[panda-force] authentication bootstrap failed", error);
  showAuthFailure(t("errors.couldNotOpenTheWorkspacePleaseReload"));
});
