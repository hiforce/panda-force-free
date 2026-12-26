import { withGitApproval } from "../workspace-tools/git-access.js";
import type { ProjectGitCatalog, ProjectRepository, RepositoryAction } from "../../shared/connectors/contracts.js";
import { escapeHtml as e } from "../../shared/html.js";
import type { Translate, MessageId } from "../../shared/i18n/messages.js";
import type { ContentProject } from "../contracts/content-project.js";
import { codexIcon } from "../core/codex-icons.js";
import { messageHtml, setMessageHtml } from "../i18n/index.js";
import { projectOverviewHeading } from "../ui/project-overview.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { connectContainerRepository } from "./container-repository.js";
import { mountContainerKey } from "../workspace-tools/container-key.js";
import { connectorApi, SystemConnectorApiError } from "../workspace-tools/connector-api.js";

type Label = (id: MessageId) => string;
const pending = (entry: ProjectRepository) => entry.status === "running" || entry.status === "queued";
const reason = (error: unknown): MessageId =>
  error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable";
function jobMessage(row: ProjectRepository): MessageId {
  if (pending(row)) return row.operation === "pull" ? "connectors.repoBusy" : "connectors.repoDownload";
  if (row.error === "dirtyTree") return "connectors.errorDirtyTree";
  if (row.error === "branchConflict") return "connectors.errorBranchConflict";
  if (row.error) return "connectors.repoFailure";
  if (row.local === "conflict") return "connectors.repoConflict";
  if (row.local === "missing") return "connectors.repoMissing";
  return row.operation === "pull" ? "connectors.repoPulled" : "connectors.repoReady";
}
function renderRow(row: ProjectRepository, catalog: ProjectGitCatalog, m: Label) {
  const credential = catalog.connectors.find((item) => item.id === row.connectorId);
  const localKey = row.connectorId.startsWith("local-ssh:");
  const idle = !pending(row);
  const action = row.local === "ready" ? "pull" : "download";
  return `<article class="repo-row" data-repo-id="${e(row.id)}">
 <div class="repo-symbol">${codexIcon("gitBranch")}</div>
 <div class="repo-info"><h3 data-i18n-ignore>${e(row.directoryName)}</h3>
 <div class="repo-url" data-i18n-ignore>${e(row.repository)}</div>
 <div class="repo-meta"><span data-i18n-ignore>${codexIcon("folderOpen")}code/${e(row.directoryName)}</span>
 ${row.branch ? `<span data-i18n-ignore>${codexIcon("gitBranch")}${e(row.branch)}</span>` : ""}
 <span>${codexIcon("link")}${localKey || credential?.localKeyBinding ? m("connectors.useContainerKey") : credential ? `<span data-i18n-ignore>${e(credential.name)}</span>` : m("connectors.projectDisabled")}</span></div></div>
 <div role="status" class="repo-state" data-state="${!idle ? "busy" : row.error ? "failed" : row.local}">${m(jobMessage(row))}</div>
 <div class="repo-actions"><button type="button" class="wb-button" data-repo-action="${action}" ${!idle || (!localKey && !credential) || row.local === "conflict" || !catalog.available ? "disabled" : ""}>${codexIcon(action === "pull" ? "refreshCw" : "download")}${m(action === "pull" ? "connectors.repoPull" : "connectors.projectDownload")}</button>
 <button type="button" class="wb-button" data-repo-action="remove" ${idle ? "" : "disabled"}>${m("connectors.repoRemove")}</button></div></article>`;
}
type Start = Parameters<typeof connectorApi.startProjectGit>[1];
function addDialog(catalog: ProjectGitCatalog, t: Translate, m: Label, save: (input: Start) => Promise<void>) {
  const modal = new ModalDialog("workbench-dialog remote-editor repo-editor");
  const el = modal.element;
  el.setAttribute("aria-labelledby", "repo-title");
  setMessageHtml(
    el,
    `<header><h2 id="repo-title">${m("connectors.projectAddRepository")}</h2></header>
 <form class="wb-form"><div class="remote-editor-body">
 <label class="wb-field"><span>${m("connectors.repoAddress")}</span><input data-url required maxlength="2048" spellcheck="false" autocomplete="off"></label>
 <label class="wb-field"><span>${m("connectors.repoCredential")}</span><select data-credential required><option value="container-ssh" selected>${m("connectors.useContainerKey")}</option>${catalog.connectors
   .filter((c) => !c.localKeyBinding)
   .map((c) => `<option value="${e(c.id)}" data-i18n-ignore>${e(c.name)}</option>`)
   .join("")}</select></label>
 <div data-container-option hidden><div data-container-key></div><p class="wb-help">${m("connectors.keyRepoHint")}</p></div>
 <div><a href="/settings/credentials#git" target="_blank" rel="noopener">${m("connectors.manageGit")}</a></div>
 <label class="wb-choice"><input type="checkbox" data-auto checked><span>${m("connectors.repoAuto")}</span></label>
 <p class="wb-help" data-path data-i18n-ignore></p><p role="alert"></p></div>
 <div class="remote-editor-actions"><button type="button" class="wb-button" data-cancel>${m("common.cancel")}</button><button type="submit" class="wb-button primary">${m("connectors.projectAddRepository")}</button></div></form>`,
  );
  const url = el.querySelector<HTMLInputElement>("[data-url]")!,
    credential = el.querySelector<HTMLSelectElement>("[data-credential]")!,
    auto = el.querySelector<HTMLInputElement>("[data-auto]")!,
    submit = el.querySelector<HTMLButtonElement>('[type="submit"]')!;
  const preview = () => {
    el.querySelector("[data-path]")!.textContent = url.value.trim()
      ? "code/" +
        url.value
          .trim()
          .split("/")
          .pop()!
          .replace(/\.git$/i, "")
      : "";
  };
  let generated = "",
    last = "",
    id = "";
  const lifetime = new AbortController(),
    panel = el.querySelector<HTMLElement>("[data-container-option]")!;
  let releaseKey: (() => void) | undefined,
    fingerprint = "";
  credential.onchange = () => {
    panel.hidden = credential.value !== "container-ssh";
    releaseKey?.();
    releaseKey = undefined;
    fingerprint = "";
    submit.disabled = !panel.hidden;
    if (!panel.hidden)
      releaseKey = mountContainerKey(el.querySelector<HTMLElement>("[data-container-key]")!, t, (fp) => {
        fingerprint = fp;
        submit.disabled = false;
      });
    const next = catalog.connectors.find((item) => item.id === credential.value);
    if (!url.value || url.value === generated) url.value = generated = next?.repository ?? "";
    url.readOnly = !!next && !next.needsRepository && !next.group;
    if (url.readOnly) url.value = generated = next?.repository ?? "";
    preview();
  };
  credential.dispatchEvent(new Event("change"));
  url.oninput = preview;
  function close() {
    lifetime.abort();
    releaseKey?.();
    modal.close();
    el.remove();
    modal.restoreFocus();
  }
  el.querySelector<HTMLButtonElement>("[data-cancel]")!.onclick = close;
  modal.interceptCancel(close);
  el.querySelector("form")!.onsubmit = async (ev) => {
    ev.preventDefault();
    if (submit.disabled) return;
    const payload: Omit<Start, "id"> & { repository: string } = {
      connectorId: credential.value,
      repository: url.value.trim(),
      operation: (auto.checked ? "download" : "register") as RepositoryAction,
      access: "read" as const,
    };
    if (JSON.stringify(payload) !== last) {
      last = JSON.stringify(payload);
      id = crypto.randomUUID();
    }
    submit.disabled = true;
    const status = el.querySelector('[role="alert"]')!;
    status.textContent = t("common.loading");
    try {
      credential.disabled = true;
      url.disabled = true;
      auto.disabled = true;
      if (payload.connectorId === "container-ssh") {
        const linked = await connectContainerRepository(payload.repository, fingerprint, lifetime.signal);
        if (!linked || lifetime.signal.aborted) {
          status.textContent = "";
          return;
        }
        payload.localKey = linked;
      }
      await withGitApproval(payload.repository, lifetime.signal, () => save({ ...payload, id }));
      if (el.isConnected) close();
    } catch (error) {
      status.textContent = t(reason(error));
    } finally {
      credential.disabled = false;
      url.disabled = false;
      auto.disabled = false;
      submit.disabled = false;
    }
  };
  modal.show({ initialFocus: url });
  return close;
}
function mount(section: HTMLElement, project: string, t: Translate, m: Label) {
  const controller = new AbortController(),
    signal = controller.signal;
  const list = section.querySelector<HTMLElement>("[data-repo-list]")!,
    status = section.querySelector<HTMLElement>("[data-repo-status]")!,
    add = section.querySelector<HTMLButtonElement>("[data-repo-add]")!;
  let catalog: ProjectGitCatalog | undefined,
    dispose: (() => void) | undefined,
    timer: ReturnType<typeof setTimeout> | undefined,
    epoch = 0;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void load(), 1500);
  };
  async function load(manual = false) {
    const version = ++epoch;
    clearTimeout(timer);
    try {
      const data = await connectorApi.repositories(project, signal);
      if (version !== epoch || signal.aborted) return;
      catalog = data;
      const rows = data.repositories ?? [];
      add.disabled = !data.available;
      setMessageHtml(
        list,
        rows.length
          ? rows.map((row) => renderRow(row, data, m)).join("")
          : `<div class="repo-empty">${codexIcon("folderOpen")}<h3>${m("connectors.repoEmpty")}</h3><p>${m("connectors.projectCodeHint")}</p></div>`,
      );
      status.textContent = !data.available
        ? t("connectors.workspacesUnavailable")
        : manual
          ? t("connectors.repoChecked")
          : "";
      if (rows.some(pending)) schedule();
    } catch (err) {
      if (!signal.aborted && version === epoch) {
        status.textContent = t(reason(err));
        if (catalog?.repositories?.some(pending)) schedule();
      }
    }
  }
  async function start(input: Start) {
    await connectorApi.startProjectGit(project, input, signal);
    void load();
  }
  add.onclick = () => {
    if (catalog) dispose = addDialog(catalog, t, m, start);
  };
  section.querySelector<HTMLButtonElement>("[data-repo-check]")!.onclick = () => {
    status.textContent = t("common.loading");
    void load(true);
  };
  list.onclick = async (event) => {
    const button =
      event.target instanceof Element ? event.target.closest<HTMLButtonElement>("[data-repo-action]") : null;
    const row = catalog?.repositories?.find(
      (item) => item.id === button?.closest<HTMLElement>("[data-repo-id]")?.dataset.repoId,
    );
    if (!button || !row || button.disabled) return;
    const operation = button.dataset.repoAction;
    button.disabled = true;
    try {
      if (operation === "remove") {
        if (
          await confirmAction({
            title: "connectors.repoRemove",
            message: "connectors.repoConfirm",
            confirmText: "connectors.repoRemove",
            signal,
          })
        ) {
          await connectorApi.forgetRepository(project, row.id, signal);
          await load();
        }
      } else if (operation === "pull" || operation === "download") {
        await start({
          id: crypto.randomUUID(),
          connectorId: row.connectorId,
          repository: row.repository,
          directoryName: row.directoryName,
          access: row.access,
          operation,
        });
      }
    } catch (err) {
      status.textContent = t(reason(err));
    } finally {
      button.disabled = false;
    }
  };
  void load();
  return () => {
    controller.abort();
    clearTimeout(timer);
    dispose?.();
    section.remove();
  };
}
export function createRepositoryView(t: Translate, projects: () => ContentProject[]) {
  let release: (() => void) | undefined, element: HTMLElement | undefined;
  function hide() {
    release?.();
    release = undefined;
    element = undefined;
  }
  function show(host: HTMLElement, project = "") {
    if (element?.parentElement === host && element.dataset.repoProject === project) return;
    hide();
    const m: Label = (id) => messageHtml(id, undefined, t);
    setMessageHtml(
      host,
      `<section class="project-overview repo-page" data-repo-project="${e(project)}">${projectOverviewHeading(
        t,
        project,
        projects().find((item) => item.id === project),
        "",
        "code",
      )}
 <header class="project-section-heading"><div><h2>${m("connectors.projectCodeRepositories")}</h2><p>${m("connectors.projectCodeHint")}</p></div>
 <div class="repo-actions"><button type="button" class="wb-button" data-repo-check>${codexIcon("refreshCw")}${m("connectors.repoCheck")}</button><button type="button" class="wb-button primary" data-repo-add disabled>${codexIcon("plus")}${m("connectors.projectAddRepository")}</button></div></header>
 <div class="repo-notice"><span role="status" data-repo-status>${m("common.loading")}</span><a href="/settings/credentials#git" target="_blank" rel="noopener">${m("connectors.manageGit")}</a></div><div data-repo-list></div></section>`,
    );
    element = host.querySelector<HTMLElement>("[data-repo-project]")!;
    release = mount(element, project, t, m);
  }
  return { show, hide };
}
