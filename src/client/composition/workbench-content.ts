import { gadgetApplicationNavigation, systemGadgetCapabilities } from "../../gadget/system/client/bindings.js";
import { systemGadgetRegistry } from "../../gadget/system/client/registry.js";
import { systemComposerMount } from "../../gadget/system/client/composer-host.js";
import { composerFrame, refreshComposerFrame } from "../composer/creation-composer-frame.js";
import { createComposerDisclosure } from "../composer/message-composer-disclosure.js";
import { managedCover } from "../templates/covers.js";
import { createBotNavigation } from "../bots/navigation.js";
import { createComposerHost } from "../creation/composer/gadget-host.js";
import { createActivityHost } from "../creation/gadget-activity.js";
import { createCreationHome } from "../creation/home.js";
import { creationNotificationActions } from "../creation/notification-actions.js";
import { creationSessionRoute } from "../navigation/creation-session-route.js";
import { createLazyContentWorkspace } from "./lazy-content-workspace.js";
import { requireElement } from "../core/dom.js";
import { GadgetWorkspace } from "../gadget/workspace.js";
import { NotificationCenter } from "../notifications/controller.js";
import { contentSearchPane } from "../search/content.js";
import { createMemorySourceReader } from "../projects/memory-source-reader.js";
import { createLazySettingsPage } from "../settings-pages/lazy.js";
import { createLazyTemplateManager } from "../templates/lazy-settings.js";
import { createExecutorWorkspace } from "../workspace-tools/executor-workspace.js";
import { createWorkspaceToolNavigation } from "../workspace-tools/navigation.js";
import { lazySurface } from "./lazy-surface.js";
import { registerWorkbenchSurfaces } from "./workbench-registry.js";

import type { BusinessProjects, EnvironmentPort, NavigationPort } from "../contracts/features.js";
import type { WorkbenchSurfaces } from "../contracts/workbench.js";
import type { createCreationSessionHost } from "./creation-session.js";
import type { createCreationBridge } from "./creation-bridge.js";
import type { workbenchSessionScope } from "./workbench-state.js";

type WorkbenchContentOptions = {
  t: EnvironmentPort["t"];
  identityKey: string;
  i18n: EnvironmentPort["i18n"];
  catalog: BusinessProjects;
  recent: { ready(): boolean; load(): Promise<void> };
  startTask: NavigationPort["startNewTask"];
  creationBridge: ReturnType<typeof createCreationBridge>;
  mountCreation: ReturnType<typeof createCreationSessionHost>["mount"];
} & Pick<ReturnType<typeof workbenchSessionScope>, "creationProject" | "isInSession">;

/** Builds domain surfaces at the shell's mount points after the DOM is ready. */
export function createWorkbenchContent({
  t,
  identityKey,
  i18n,
  creationProject,
  isInSession,
  catalog,
  recent,
  startTask,
  creationBridge,
  mountCreation,
}: WorkbenchContentOptions): WorkbenchSurfaces {
  const projects = () => catalog.projects();

  const notifications: WorkbenchSurfaces["notifications"] = (navigate) => {
    return new NotificationCenter(t, identityKey, creationNotificationActions(t, identityKey, navigate));
  };

  const documents: WorkbenchSurfaces["documents"] = (onDocumentFocusChanged) => {
    return lazySurface(
      t,
      (entry) => (entry ? import("/workbench-documents.bundle.js?retry=1") : import("/workbench-documents.bundle.js")),
      (runtime) => runtime.createWorkbenchDocuments({ t, identityKey, catalog, onDocumentFocusChanged }),
    );
  };

  const navigation: WorkbenchSurfaces["navigation"] = ({ navigate, mountComposer, updateCreation }) => {
    const memorySource = createMemorySourceReader(t);
    const projectCode = createLazyContentWorkspace("code", t, identityKey, projects, navigate);
    const projectMemory = createLazyContentWorkspace("memory", t, identityKey, projects, navigate);
    const projectContent = createLazyContentWorkspace(
      "project",
      t,
      identityKey,
      projects,
      navigate,
      undefined,
      mountComposer,
    );
    const templateManager = createLazyTemplateManager(t, identityKey, (selection) => {
      navigate("/create");
      queueMicrotask(() => {
        if (creationSessionRoute()?.key === "creation:personal:new") {
          creationBridge.selectSkill(selection);
          updateCreation();
        }
      });
    });
    const skills = createLazyContentWorkspace("skills", t, identityKey, projects, navigate, templateManager);
    const publish = createLazyContentWorkspace("publish", t, identityKey, projects, navigate, templateManager);
    const bots = createLazySettingsPage(t, "botWorkspace");
    const botNavigation = createBotNavigation(t, identityKey, () => ({
      key: globalThis.__pandaForceIdentityKey,
      canUseBots: globalThis.__pandaForceIdentity?.role !== "member",
    }));
    return {
      memorySource,
      projectCode,
      projectMemory,
      projectContent,
      skills,
      publish,
      bots,
      botNavigation,
    };
  };

  const tools: WorkbenchSurfaces["tools"] = (navigate) => {
    return createWorkspaceToolNavigation(
      t,
      identityKey,
      () => ({
        restricted: globalThis.__pandaForceIdentity?.role === "member",
      }),
      navigate,
      (translate) => createExecutorWorkspace(translate, createLazySettingsPage(translate, "mediaExecutors")),
    );
  };

  const conversation: WorkbenchSurfaces["conversation"] = ({
    navigate,
    openSession,
    visibleThreads,
    allProjects,
    status,
  }) => {
    const creationWorkspace = mountCreation(t, identityKey, navigate, projects, creationBridge);
    const registry = systemGadgetRegistry({
      composer: { frame: composerFrame, refresh: refreshComposerFrame, disclosure: createComposerDisclosure },
      skillCover: managedCover,
    });
    const composer: Parameters<typeof createComposerHost>[0] = {
      identity: identityKey,
      navigate,
      projects: () => allProjects().map((p) => ({ id: p.id, title: p.name, description: p.code })),
      project: creationProject,
      taskDraft: (project) => (isInSession() || creationProject() !== project ? "" : requireElement("#prompt").value),
      startTask: (prompt, project) => {
        const selected = project === "personal" ? null : project;
        startTask({ projectId: selected, keepRoute: true });
        const input = requireElement("#prompt");
        input.value = prompt;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        navigate("/new" + (selected ? "?project=" + encodeURIComponent(selected) : ""));
        requireElement("#composer").requestSubmit();
      },
    };
    const capabilities = systemGadgetCapabilities({
      composer: createComposerHost(composer),
      creations: createActivityHost(identityKey, () => allProjects().map(({ id, name }) => ({ id, name })), navigate),
      openSession,
      ready: () => catalog.ready,
      loadProjects: () => catalog.load(),
      recent,
      sessions: visibleThreads,
      projects: allProjects,
      projectForSession: (id) => catalog.projectForSession(id) ?? null,
      status,
    });
    const composerMount = systemComposerMount(registry, capabilities, t, () => i18n.locale, {
      identity: identityKey,
      navigate,
      composer: (project, creationClosed) =>
        createComposerHost({ ...composer, project: () => project, creationClosed }),
    });
    const creative = createCreationHome(t, identityKey, projects, navigate);
    const gadgetHome = new GadgetWorkspace(
      t,
      () => i18n.locale,
      registry,
      capabilities,
      gadgetApplicationNavigation(navigate),
    );
    return { creationWorkspace, composerMount, creative, gadgetHome };
  };

  return {
    notifications,
    documents,
    navigation,
    tools,
    conversation,
    register: (surfaces) => registerWorkbenchSurfaces(surfaces, identityKey),
    mountContentSearch: (host, projects) => contentSearchPane(host, t, projects),
    saveDraft: creationBridge.saveDraft,
    restoreDraft: creationBridge.restoreDraft,
  };
}
