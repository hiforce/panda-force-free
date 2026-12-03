import type { SiteThemeDescriptor } from "../../shared/presentation/themes.js";
import type { Translate } from "../../shared/i18n/messages.js";
import type { DocumentSpace } from "../../shared/documents/contracts.js";
import type { SiteBuild, SiteBuildRequest, BuildAvailability } from "../../shared/builds/jobs.js";
import { localizeText, errorText } from "../i18n/index.js";

import { siteBuildApi, SiteBuildApiError } from "./api.js";
import { activeBuild } from "./views.js";
import { createSiteBuildWorkspaceView } from "./workspace-view.js";
import { createBuildWorkspaceReads, type BuildWorkspaceMetadata } from "./workspace-reads.js";
import type { DocumentPublicationScope } from "../documents/publication/port.js";
import type { SiteSourceProfile } from "../../shared/sites/profile.js";
import { createBuildThemeSelection } from "./theme-selection.js";
import type { BuildEngine } from "../../shared/builds/engines.js";

/** This surface owns inspection and form state; job state remains server-owned across navigation. */
export function createSiteBuildWorkspace(
  t: Translate,
  delivery: { open(space: DocumentSpace, build: SiteBuild): void; close(): void },
) {
  const themeSelection = createBuildThemeSelection(t);
  const view = createSiteBuildWorkspaceView(t, themeSelection);
  const { dialog, get, notice } = view;
  let epoch = 0;
  let selected = "";
  let busy = false;
  let projectId: string | undefined;
  let reads: ReturnType<typeof createBuildWorkspaceReads> | undefined;
  let space: DocumentSpace | null = null;
  let current: SiteBuild | null = null;
  let jobs: SiteBuild[] = [];
  let themes: SiteThemeDescriptor[] = [];
  let defaults: Record<string, string> = {};
  let sourceProfile: SiteSourceProfile | null = null;
  let availability: BuildAvailability = { state: "unconfigured", engines: {} };
  let pending: SiteBuildRequest | null = null;

  function close() {
    delivery.close();
    themeSelection.close();
    view.clearPreview();
    epoch++;
    reads?.dispose();
    reads = undefined;
    space = null;
    projectId = undefined;
    current = null;
    view.close();
  }
  function report(error: unknown) {
    notice(errorText(error instanceof SiteBuildApiError ? error.payload : null, t, "builds.unavailable"), true);
  }
  function controls() {
    view.controls({ availability, busy, defaults, sourceProfile, space, themes });
  }

  function applyMetadata({ availability: result, themes: catalog, configuration, native }: BuildWorkspaceMetadata) {
    space = configuration.space;
    const firstLoad = !themes.length;
    availability = result;
    themes = catalog.themes;
    defaults = catalog.defaults;
    themeSelection.update(native.themes);
    sourceProfile = configuration.profile;
    if (firstLoad) applyEdition();
    if (firstLoad && space.engine === "markdown" && space.theme !== "default") {
      const configured = themes.find((item) => `${item.id}@${item.version}` === space?.theme);
      if (configured) get<HTMLSelectElement>("#build-engine").value = configured.engine;
    }
    const labels = {
      ready: "builds.availabilityReady",
      unconfigured: "builds.availabilityUnconfigured",
      unavailable: "builds.availabilityUnavailable",
      incompatible: "builds.availabilityIncompatible",
    } as const;
    localizeText(get("#buildAvailability"), labels[result.state], undefined, t);
    controls();
  }

  function applyJobs(result: SiteBuild[]) {
    jobs = result;
    if (!selected && jobs.length) selected = jobs[0]!.id;
    view.history(jobs, selected);
  }
  async function action(name: string, button: HTMLButtonElement) {
    const generation = epoch;
    if (name === "theme" && space) {
      const engine = get<HTMLSelectElement>("#build-engine").value as BuildEngine,
        ref = space.theme === "default" ? defaults[engine] : space.theme,
        configured = themes.find((value) => value.id + "@" + value.version === ref && value.engine === engine);
      await themeSelection.choose(engine, configured);
      if (generation === epoch) controls();
      return;
    }
    if (name === "refresh") {
      await reads?.refresh(true);
      return;
    }
    if (name === "select") {
      selected = button.dataset.id!;
      view.resetDetail();
      view.history(jobs, selected);
      await reads?.loadDetail();
      return;
    }
    if (!current) return;
    if (name === "publish" && space) {
      delivery.open(space, current);
      return;
    }
    if (["preview", "logs", "snapshot"].includes(name)) {
      view.tab(name, current);
      return;
    }
    if (name === "delete" || name === "keep") {
      get<HTMLElement>("#buildDeleteConfirm").hidden = name === "keep";
      return;
    }
    if (name === "download") {
      await siteBuildApi.download(current.id);
      return;
    }
    if (name === "cancel") await siteBuildApi.cancel(current.id);
    if (name === "confirm-delete") {
      const removedId = current.id;
      await siteBuildApi.remove(removedId);
      if (generation !== epoch) return;
      if (selected === removedId) selected = "";
      if (current?.id === removedId) {
        current = null;
        view.resetDetail(false);
      }
    }
    if (generation !== epoch) return;
    await reads?.refresh();
    if (generation !== epoch) return;
    if (!current) localizeText(get("#buildDetail"), "builds.selectBuild", undefined, t);
  }
  view.interceptCancel(close);
  dialog.addEventListener("change", (event) => {
    if ((event.target as Element)?.id === "build-engine") {
      themeSelection.engineChanged();
      controls();
    }
    if ((event.target as Element)?.id === "build-locale") {
      applyEdition();
      controls();
    }
  });
  function applyEdition() {
    const edition = sourceProfile?.editions[get<HTMLInputElement>("#build-locale").value];
    if (!edition) return;
    for (const [key, value] of Object.entries({ title: edition.title, url: edition.url, basePath: edition.basePath }))
      get<HTMLInputElement>("#build-" + key).value = value;
  }
  dialog.addEventListener("click", (event) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-build-action]") : null;
    if (!button || button.disabled) return;
    if (button.dataset.buildAction === "close") {
      close();
      return;
    }
    const generation = epoch;
    button.disabled = true;
    void action(button.dataset.buildAction!, button)
      .catch((error) => {
        if (generation === epoch) report(error);
      })
      .finally(() => {
        if (generation === epoch) controls();
      });
  });
  dialog.addEventListener("submit", (event) => {
    event.preventDefault();
    if (busy || !space || get<HTMLButtonElement>("#createSiteBuild").disabled) return;
    const fields = Object.fromEntries(
      [...new FormData(get<HTMLFormElement>("#siteBuildForm"))].map(([key, value]) => [
        key.replace(/^site-/, ""),
        value,
      ]),
    );
    const request = {
      id: pending?.id || crypto.randomUUID(),
      spaceId: space.id,
      ...(projectId ? { projectId } : {}),
      spaceVersion: space.version,
      ...fields,
      ...(themeSelection.reference() ? { nativeTheme: themeSelection.reference()! } : {}),
    } as unknown as SiteBuildRequest;
    if (pending && JSON.stringify(pending) !== JSON.stringify(request)) request.id = crypto.randomUUID();
    pending = request;
    busy = true;
    controls();
    notice(t("builds.creating"));
    const generation = epoch;
    void siteBuildApi
      .create(request)
      .then(async ({ build }) => {
        if (generation !== epoch) return;
        pending = null;
        selected = build.id;
        view.resetDetail();
        if (window.matchMedia("(max-width: 700px)").matches) get<HTMLDetailsElement>(".builds-settings").open = false;
        notice("");
        await reads?.refresh();
      })
      .catch((error) => {
        if (generation === epoch) report(error);
      })
      .finally(() => {
        if (generation === epoch) {
          busy = false;
          controls();
        }
      });
  });
  return {
    close,
    open(
      value: DocumentSpace,
      initialSelection?: { locale: string; returnFocus?: HTMLElement; scope?: DocumentPublicationScope },
    ) {
      close();
      const previous = initialSelection?.returnFocus || document.activeElement;
      space = value;
      projectId = initialSelection?.scope?.storage === "files" ? initialSelection.scope.projectId : undefined;
      jobs = [];
      selected = "";
      view.resetDetail();
      current = null;
      busy = false;
      pending = null;
      themes = [];
      defaults = {};
      themeSelection.reset();
      sourceProfile = null;
      availability = { state: "unconfigured", engines: {} };
      reads = createBuildWorkspaceReads({
        spaceId: value.id,
        projectId,
        selected: () => selected,
        shouldPoll: () => !document.hidden && jobs.some(activeBuild),
        applyMetadata,
        applyJobs,
        applyDetail({ build, logs }) {
          current = build;
          view.detail(build, logs, controls);
        },
        report,
      });
      view.open(value, initialSelection?.locale, previous);
      controls();
      const generation = epoch;
      notice(t("builds.loading"));
      void reads
        .refresh(true)
        .then(() => {
          if (generation === epoch) notice("");
        })
        .catch((error) => {
          if (generation === epoch) report(error);
        });
      reads.poll();
    },
  };
}
