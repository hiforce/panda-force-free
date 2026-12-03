import type { BuildAvailability, SiteBuild } from "../../shared/builds/jobs.js";
import type { DocumentSpace } from "../../shared/documents/contracts.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { SiteThemeDescriptor } from "../../shared/presentation/themes.js";
import type { SiteSourceProfile } from "../../shared/sites/profile.js";
import { errorText, localizeText, setMessageHtml } from "../i18n/index.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { createSitePreview } from "./preview.js";
import type { createBuildThemeSelection } from "./theme-selection.js";
import { buildDetail, buildFrame, buildHistory } from "./views.js";

type ThemeChoice = ReturnType<ReturnType<typeof createBuildThemeSelection>["current"]>;
interface BuildControlsState {
  space: DocumentSpace | null;
  busy: boolean;
  availability: BuildAvailability;
  themes: SiteThemeDescriptor[];
  defaults: Record<string, string>;
  sourceProfile: SiteSourceProfile | null;
}

function readTheme(
  engine: string,
  state: BuildControlsState,
  selection: Pick<ReturnType<typeof createBuildThemeSelection>, "current">,
) {
  const reference = state.space?.theme === "default" ? state.defaults[engine] : state.space?.theme;
  const theme = state.themes.find((value) => `${value.id}@${value.version}` === reference);
  return { theme, chosen: selection.current(engine, theme) };
}

function themeHint(
  t: Translate,
  chosen: ThemeChoice,
  theme: SiteThemeDescriptor | undefined,
  availability: BuildAvailability,
  source: SiteSourceProfile | null,
  hasEdition: boolean,
) {
  if (chosen.native && !availability.nativeResources && availability.state === "ready")
    return t("builds.resourceBuildExecutorRequired");
  if (!chosen.native && !availability.themes && availability.state === "ready")
    return t("builds.themeExecutorRequired");
  if (!chosen.native && theme?.kind === "installed" && !availability.trustedThemes)
    return t("builds.trustedThemeExecutorRequired");
  if (source && !availability.siteProjects) return t("builds.sourceProjectExecutorRequired");
  if (source && !hasEdition) return t("documents.sourceEditionMissing");
  return chosen.compatible ? chosen.description : t("builds.incompatibleTheme");
}

export function createSiteBuildWorkspaceView(
  t: Translate,
  selection: Pick<ReturnType<typeof createBuildThemeSelection>, "current">,
) {
  const modal = new ModalDialog("builds-dialog", { id: "siteBuildDialog" });
  const dialog = modal.element;
  const preview = createSitePreview(t);
  const get = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  let signature = "";
  let tabName = "logs";

  function controls(state: BuildControlsState) {
    const { availability, busy, sourceProfile } = state;
    const engine = get<HTMLSelectElement>("#build-engine")?.value;
    const { theme, chosen } = readTheme(engine, state, selection);
    const hasEdition = Boolean(sourceProfile?.editions[get<HTMLInputElement>("#build-locale").value]);
    const create = get<HTMLButtonElement>("#createSiteBuild");
    if (create) {
      const themeBlocked = chosen.native
        ? !availability.nativeResources
        : !availability.themes || (theme?.kind === "installed" && !availability.trustedThemes);
      create.disabled =
        busy ||
        !chosen.compatible ||
        themeBlocked ||
        (Boolean(sourceProfile) && (!availability.siteProjects || !hasEdition)) ||
        availability.state !== "ready" ||
        !availability.engines[engine as "hexo" | "docusaurus"];
      if (create.dataset.creating !== String(busy)) {
        create.dataset.creating = String(busy);
        localizeText(create, busy ? "builds.creating" : "builds.build", undefined, t);
      }
    }
    for (const button of dialog.querySelectorAll<HTMLButtonElement>("[data-build-action]"))
      button.disabled = busy && !["close", "preview", "logs", "snapshot"].includes(button.dataset.buildAction!);
    const preset = get("#buildPreset");
    if (preset) preset.textContent = chosen.label;
    const hint = get("#buildThemeHint");
    if (hint) hint.textContent = themeHint(t, chosen, theme, availability, sourceProfile, hasEdition);
  }

  function history(jobs: SiteBuild[], selected: string) {
    const target = get("#buildHistory");
    const top = target.scrollTop;
    setMessageHtml(target, buildHistory(t, jobs, selected));
    target.scrollTop = top;
  }

  function tab(next: string, job: SiteBuild | null) {
    tabName = next;
    for (const [key, id] of [
      ["preview", "Preview"],
      ["logs", "Log"],
      ["snapshot", "Snapshot"],
    ]) {
      const pane = get(`#build${id}Pane`);
      if (pane) pane.hidden = next !== key;
      get<HTMLButtonElement>(`[data-build-action="${key}"]`)?.setAttribute("aria-pressed", String(next === key));
    }
    if (next === "preview" && job?.artifactAvailable) void preview.mount(get("#buildPreviewMount"), job.id);
  }

  function detail(job: SiteBuild, logs: string, updateControls: () => void) {
    const next = JSON.stringify({ ...job, updatedAt: 0 });
    if (next !== signature) {
      signature = next;
      setMessageHtml(get("#buildDetail"), buildDetail(t, job));
      if (job.error)
        get("#buildError").textContent = errorText({ messageId: `builds.${job.error}` }, t, "builds.buildFailed");
      tab(tabName === "preview" && !job.artifactAvailable ? "logs" : tabName, job);
      updateControls();
    }
    const target = get("#buildLogPane");
    const following = target.scrollHeight - target.clientHeight - target.scrollTop < 24;
    const value = logs || t("builds.noLogs");
    if (target.textContent !== value) {
      target.textContent = value;
      if (following) target.scrollTop = target.scrollHeight;
    }
  }

  return {
    dialog,
    get,
    controls,
    history,
    tab,
    detail,
    resetDetail(resetTab = true) {
      signature = "";
      if (resetTab) tabName = "logs";
    },
    notice(value: string, error = false) {
      const target = get("#buildNotice");
      if (target) {
        target.textContent = value;
        target.dataset.error = String(error);
      }
    },
    clearPreview: () => preview.clear(),
    open(space: DocumentSpace, locale: string | undefined, previous: Element | null) {
      setMessageHtml(dialog, buildFrame(t, space));
      if (locale !== undefined) get<HTMLInputElement>("#build-locale").value = locale;
      modal.show({ returnFocus: previous instanceof HTMLElement ? previous : null });
    },
    close() {
      modal.close();
      modal.restoreFocus();
    },
    interceptCancel: (dismiss: () => void) => modal.interceptCancel(dismiss),
  };
}
