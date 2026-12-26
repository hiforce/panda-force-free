import { storage, STORAGE_KEYS } from "./storage.js";
export const routeEvent = "panda-force:route-demand";
export function restoringThread() {
  return typeof location !== "undefined" && location.pathname === "/" && !!storage.get(STORAGE_KEYS.activeThread);
}
export function sidebarSessions() {
  return (
    typeof document !== "undefined" &&
    document.querySelector?.("#sidebar")?.getAttribute("data-sidebar-tab") === "sessions"
  );
}
export function needsSessions() {
  if (typeof location === "undefined") return true;
  const url = new URL(location.href);
  return (
    restoringThread() ||
    sidebarSessions() ||
    /^\/(new|task|tasks)(\/|$)/.test(url.pathname) ||
    (url.pathname === "/project" && url.searchParams.get("tab") === "sessions")
  );
}
export function whenSessions(signal: AbortSignal, start: () => void) {
  function activate() {
    if (!needsSessions()) return;
    window.removeEventListener(routeEvent, activate);
    start();
  }
  window.addEventListener(routeEvent, activate, { signal });
  activate();
}
