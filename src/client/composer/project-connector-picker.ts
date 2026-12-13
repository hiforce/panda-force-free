import type {
  GitWorkspaceAccess,
  GitWorkspaceBindingView,
  ProjectGitCatalog,
  ProjectGitConnectorOption,
} from "../../shared/connectors/contracts.js";
import type { MessageId, Translate } from "../../shared/i18n/messages.js";
import { isMessageId } from "../../shared/i18n/message-id.js";
import { escapeHtml } from "../../shared/html.js";
import { ModalDialog } from "../ui/modal-dialog.js";
import { confirmAction } from "../ui/confirmation-dialog.js";
import { syncComposerPanelViewport } from "../ui/composer-panel-viewport.js";
import { codexIcon } from "../core/codex-icons.js";
import { requireElement } from "../core/dom.js";
import { localizeText, messageHtml, setMessageHtml } from "../i18n/index.js";
import { connectorApi, SystemConnectorApiError } from "../workspace-tools/connector-api.js";

type Selection = { connector: ProjectGitConnectorOption; directoryName: string; access: GitWorkspaceAccess };

async function checkoutAttachment(project: string, selection: Selection, id: string, name: string) {
  const { connector, directoryName, access } = selection;
  const input = { id, connectorId: connector.id, directoryName, access, repository: connector.repository };
  // Re-use the same durable operation ID if the first receipt was lost.
  let job;
  try {
    job = await connectorApi.startProjectGit(project, input);
  } catch (error) {
    if (error instanceof SystemConnectorApiError) throw error;
    job = await connectorApi.startProjectGit(project, input);
  }
  const deadline = Date.now() + 21 * 60 * 1000;
  let consecutiveErrors = 0;
  while (job.status === "queued" || job.status === "running") {
    if (Date.now() > deadline) throw new Error("connectors.errorUnavailable");
    await new Promise((resolve) => setTimeout(resolve, 1000));
    try {
      job = await connectorApi.projectGitStatus(project, id);
      consecutiveErrors = 0;
    } catch (error) {
      if (++consecutiveErrors >= 5) throw error;
    }
  }
  if (job.status !== "complete" || !job.binding) {
    const message = "connectors.error" + (job.error ?? "unavailable").replace(/^./, (letter) => letter.toUpperCase());
    throw new Error(isMessageId(message) ? message : "connectors.errorUnavailable");
  }
  const binding = job.binding;
  // A draft stores a simple checkout reference, never provider secrets or the local capability.
  const context = [
    "PandaForce project Git connector checkout",
    "Project: " + project,
    "Repository: " + binding.repository,
    "Project-relative directory: " + binding.relativePath,
    "Working directory: " + binding.workspace,
    "Upstream access: " + binding.access,
    "",
    "The repository is available in the project code directory. Work with it using ordinary Git commands inside this checkout.",
    binding.checkoutOnly
      ? "This is a local working copy. Authentication was scoped to the server checkout. Do not fetch or push with host credentials."
      : "The configured connector supplies its own scoped authentication. No upstream credentials are included in this reference.",
    "Respect the granted access and existing local changes.",
  ].join("\n");
  return new File([context], name, { type: "text/plain" });
}

function renderProjectRepositories(
  catalog: ProjectGitCatalog,
  list: HTMLElement,
  msg: (id: MessageId) => string,
  feedback: (id: MessageId) => void,
  attach: boolean,
) {
  const choices = catalog.available ? catalog.connectors : [];
  const checkouts = catalog.checkouts
    .map((binding) => {
      const connector = choices.find((item) => item.id === binding.connectorId);
      const available = !!connector && !binding.revoked && !!binding.checkoutOnly === !!catalog.checkoutOnly;
      return `<div class="project-connector-bound"><button type="button" class="composer-add-document-row" data-project-checkout="${escapeHtml(binding.id)}" ${available ? "" : "disabled"}>
        ${codexIcon("folderOpen")}<span><strong data-i18n-ignore>${escapeHtml(binding.relativePath ?? binding.workspace)}</strong><small data-i18n-ignore>${escapeHtml(binding.repository)}</small></span>${attach ? codexIcon("plus") : codexIcon("download")}</button>
        <div class="project-connector-binding-actions"><small>${msg(binding.revoked ? "connectors.workspaceCleanupPending" : available ? "connectors.workspaceBound" : "connectors.workspaceBlocked")} · ${msg(binding.access === "read-write" ? "connectors.workspaceReadWrite" : "connectors.workspaceRead")}</small>
        <button type="button" class="wb-button" data-project-git-unbind="${escapeHtml(binding.id)}">${msg("connectors.unbindWorkspace")}</button></div></div>`;
    })
    .join("");
  setMessageHtml(
    list,
    `${checkouts ? `<h3>${msg("connectors.projectCodeRepositories")}</h3>${checkouts}` : ""}
      ${
        choices.length
          ? `<h3>${msg("connectors.projectAvailableConnectors")}</h3>${choices
              .map(
                (connector) =>
                  `<button type="button" class="composer-add-document-row" data-project-connector-select="${escapeHtml(connector.id)}">${codexIcon("link")}
          <span><strong data-i18n-ignore>${escapeHtml(connector.name)}</strong><small data-i18n-ignore>${escapeHtml(connector.group ?? (connector.needsRepository ? "HTTPS" : connector.repository))}</small></span>${codexIcon("chevronRight")}</button>`,
              )
              .join("")}`
          : ""
      }${!attach && catalog.available ? `<div class="project-connector-binding-actions"><a class="wb-button" href="/settings/credentials#git" target="_blank" rel="noopener" data-project-git-create>${msg("connectors.manageGit")}</a><button type="button" class="wb-button" data-refresh-git>${msg("common.refresh")}</button></div>` : ""}`,
  );
  feedback(
    !catalog.available
      ? "connectors.workspacesUnavailable"
      : choices.length
        ? attach
          ? "connectors.projectChooseConnector"
          : "connectors.projectManageHint"
        : "connectors.projectNoConnectors",
  );
}

/** Selection belongs to the original project draft. A long checkout uses the existing attachment lifecycle. */
export function openProjectConnectorPicker(options: {
  t: Translate;
  project: () => string;
  attach?(name: string, load: () => Promise<File>): void;
  trigger: HTMLElement;
}) {
  const { t, project, attach, trigger } = options,
    projectId = project();
  const modal = new ModalDialog("workbench-dialog composer-add-menu composer-panel project-connector-picker");
  const dialog = modal.element,
    titleId = "project-connectors-" + crypto.randomUUID(),
    lifetime = new AbortController();
  const msg = (id: MessageId) => messageHtml(id, undefined, t);
  dialog.setAttribute("aria-labelledby", titleId);
  setMessageHtml(
    dialog,
    `<header class="composer-panel-heading">
    <button type="button" class="composer-panel-action" data-project-connector-back hidden aria-label="${escapeHtml(t("common.back"))}">${codexIcon("arrowLeft")}</button>
    <h2 id="${titleId}" tabindex="-1">${msg(attach ? "composer.addConnector" : "connectors.projectCodeRepositories")}</h2>
    <button type="button" class="composer-panel-action" data-project-connector-close aria-label="${escapeHtml(t("common.close"))}">${codexIcon("x")}</button>
  </header><section class="composer-add-documents project-connector-content"><div class="composer-add-document-scroll" tabindex="0">
    <p class="wb-help">${msg("connectors.projectCodeHint")}</p><div data-project-connector-list></div>
    <p class="composer-add-status" role="status" data-project-connector-status></p>
    <button type="button" class="wb-button" data-project-connector-retry hidden>${msg("common.retry")}</button>
  </div></section>`,
  );
  const list = requireElement("[data-project-connector-list]", dialog),
    status = requireElement("[data-project-connector-status]", dialog);
  const retry = requireElement("[data-project-connector-retry]", dialog) as HTMLButtonElement;
  const back = requireElement("[data-project-connector-back]", dialog) as HTMLButtonElement;
  const heading = requireElement("h2", dialog);
  let catalog: ProjectGitCatalog | undefined,
    closed = false,
    busy = false;
  const current = () => !closed && project() === projectId;
  const viewport = () => syncComposerPanelViewport(dialog);
  function close(restore = true) {
    if (closed) return;
    closed = true;
    lifetime.abort();
    window.visualViewport?.removeEventListener("resize", viewport);
    window.visualViewport?.removeEventListener("scroll", viewport);
    window.removeEventListener("resize", viewport);
    modal.close();
    dialog.remove();
    if (restore) trigger.focus({ preventScroll: true });
  }
  function feedback(id: MessageId) {
    localizeText(status, id, undefined, t);
  }
  function render() {
    if (!catalog) return;
    back.hidden = true;
    renderProjectRepositories(catalog, list, msg, feedback, !!attach);
    retry.hidden = true;
  }
  async function load() {
    if (!projectId || projectId === "personal") {
      feedback("connectors.projectRequired");
      return;
    }
    if (!current()) return close();
    feedback("connectors.loading");
    retry.hidden = true;
    try {
      catalog = await connectorApi.projectGit(projectId, lifetime.signal);
      if (current()) render();
    } catch (error) {
      if (!current()) return;
      feedback(error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable");
      retry.hidden = false;
    }
  }
  function configure(connector: ProjectGitConnectorOption) {
    back.hidden = false;
    renderCheckoutForm(list, connector, !!catalog?.checkoutOnly, !!attach, msg, feedback, select);
  }
  function select(value: Selection) {
    if (!current() || busy) return;
    const name = "git-" + value.directoryName + ".txt",
      id = crypto.randomUUID();
    if (attach) {
      attach(name, () => checkoutAttachment(projectId, value, id, name));
      close(false);
    } else {
      void manage(async () => {
        feedback("connectors.projectDownloading");
        await checkoutAttachment(projectId, value, id, name);
        if (!current()) return;
        await load();
        if (retry.hidden) feedback("connectors.projectDownloaded");
      });
    }
  }
  async function manage(work: () => Promise<void>) {
    if (busy || !current()) return;
    busy = true;
    list.inert = true;
    back.disabled = true;
    try {
      await work();
    } catch (error) {
      if (current())
        feedback(
          error instanceof SystemConnectorApiError
            ? error.messageId
            : error instanceof Error && isMessageId(error.message)
              ? error.message
              : "connectors.errorUnavailable",
        );
    } finally {
      busy = false;
      list.inert = false;
      back.disabled = false;
    }
  }
  async function unbind(binding: GitWorkspaceBindingView) {
    if (busy || !current()) return;
    busy = true;
    try {
      if (
        !(await confirmAction({
          title: "connectors.unbindWorkspace",
          message: "connectors.unbindWorkspaceConfirm",
          values: { workspace: binding.relativePath ?? binding.workspace },
          confirmText: "connectors.unbindWorkspace",
          signal: lifetime.signal,
        })) ||
        !current()
      )
        return;
      const result = await connectorApi.removeProjectGit(projectId, binding, lifetime.signal);
      await load();
      if (current()) feedback(result.removed ? "connectors.workspaceUnbound" : "connectors.workspaceCleanupPending");
    } catch (error) {
      if (current())
        feedback(error instanceof SystemConnectorApiError ? error.messageId : "connectors.errorUnavailable");
    } finally {
      busy = false;
    }
  }
  list.addEventListener("click", (event) => {
    if (!(event.target instanceof Element) || !catalog) return;
    if (busy) return;
    if (event.target.closest("[data-refresh-git]")) return void manage(load);
    const chosen = event.target.closest<HTMLButtonElement>("[data-project-connector-select]");
    const connector = catalog.connectors.find((item) => item.id === chosen?.dataset.projectConnectorSelect);
    if (connector) return configure(connector);
    const checkout = event.target.closest<HTMLButtonElement>("[data-project-checkout]");
    const binding = catalog.checkouts.find((item) => item.id === checkout?.dataset.projectCheckout);
    const available = binding && catalog.connectors.find((item) => item.id === binding.connectorId);
    if (binding && available && !binding.revoked)
      return select({
        connector: { ...available, repository: binding.repository },
        directoryName: binding.relativePath!.slice("code/".length),
        access: binding.access,
      });
    const detached = event.target.closest<HTMLButtonElement>("[data-project-git-unbind]");
    const toRemove = catalog.checkouts.find((item) => item.id === detached?.dataset.projectGitUnbind);
    if (toRemove) void unbind(toRemove);
  });
  back.onclick = render;
  retry.onclick = () => void load();
  requireElement("[data-project-connector-close]", dialog).addEventListener("click", () => close());
  modal.interceptCancel(() => close());
  modal.dismissBackdrop(() => close(), { bubble: true });
  viewport();
  modal.show({ returnFocus: trigger, initialFocus: heading });
  window.visualViewport?.addEventListener("resize", viewport);
  window.visualViewport?.addEventListener("scroll", viewport);
  window.addEventListener("resize", viewport);
  void load();
}

function renderCheckoutForm(
  list: HTMLElement,
  connector: ProjectGitConnectorOption,
  checkoutOnly: boolean,
  attach: boolean,
  msg: (id: MessageId) => string,
  feedback: (id: MessageId) => void,
  select: (value: Selection) => void,
) {
  setMessageHtml(
    list,
    `<form class="wb-form project-connector-selection"><p data-i18n-ignore><strong>${escapeHtml(connector.name)}</strong><br>${escapeHtml(connector.group ?? (connector.needsRepository ? "HTTPS" : connector.repository))}</p>
      ${connector.group || connector.needsRepository ? `<label class="wb-field"><span>${msg("connectors.targetRepository")}</span><input name="repository" required maxlength="2048" spellcheck="false" autocomplete="off" value="${escapeHtml(connector.needsRepository ? "" : connector.repository)}"></label>` : ""}
      <details><summary>${msg("connectors.projectCodeSubdirectory")}</summary><label class="wb-field"><span>${msg("connectors.projectCodeSubdirectory")}</span><input name="directoryName" required maxlength="96" pattern="[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}" spellcheck="false" value="${escapeHtml(connector.directoryName)}"></label></details>
      <p class="wb-help" data-project-code-destination data-i18n-ignore></p>
      ${
        checkoutOnly
          ? `<p class="wb-help">${msg("connectors.projectLocalOnly")}</p>`
          : `<label class="wb-field"><span>${msg("connectors.workspaceAccess")}</span><select name="access"><option value="read">${msg("connectors.workspaceRead")}</option><option value="read-write">${msg("connectors.workspaceReadWrite")}</option></select></label>
      <p class="wb-help">${msg("connectors.workspaceAccessHint")}</p>`
      }<button class="wb-button primary" type="submit">${msg(attach ? "connectors.projectCheckoutAndAdd" : "connectors.projectDownload")}</button></form>`,
  );
  const form = requireElement("form", list) as HTMLFormElement,
    field = requireElement('[name="directoryName"]', form) as HTMLInputElement;
  const destination = requireElement("[data-project-code-destination]", form);
  form.noValidate = true;
  const preview = () => (destination.textContent = "code/" + field.value);
  preview();
  const repository = form.querySelector<HTMLInputElement>('[name="repository"]');
  if (repository)
    repository.oninput = () => {
      const address = repository.value.trim();
      field.value =
        address
          .split("/")
          .pop()
          ?.replace(/\.git$/i, "") ?? "";
      preview();
    };
  field.oninput = preview;
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!field.validity.valid) field.closest("details")?.setAttribute("open", "");
    if (!form.reportValidity()) return;
    const raw = repository?.value.trim() ?? connector.repository;
    const target = connector.group && !raw.includes("/") ? connector.group + raw : raw;
    if (connector.group && (!target.startsWith(connector.group) || target.slice(connector.group.length).includes("/")))
      return feedback("connectors.errorGitScope");
    select({
      connector: { ...connector, repository: target },
      directoryName: field.value,
      access: checkoutOnly
        ? "read"
        : ((requireElement('[name="access"]', form) as HTMLSelectElement).value as GitWorkspaceAccess),
    });
  };
  feedback(attach ? "connectors.projectCheckoutHint" : "connectors.projectManageHint");
}
