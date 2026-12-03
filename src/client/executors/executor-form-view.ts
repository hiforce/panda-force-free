import type { ExecutorCategory } from "../../shared/creation/media-executors.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { codexIcon } from "../core/codex-icons.js";
import { messageHtml } from "../i18n/index.js";
import { categoryIcons, categoryLabels } from "./executor-catalog.js";

export function executorFormHtml(t: Translate, categories: readonly ExecutorCategory[], editing: boolean) {
  return `
      <header class="session-dialog-heading executor-dialog-heading">
        <div>
          <h2 id="executor-dialog-title">${messageHtml(editing ? "creation.executorEdit" : "creation.mediaAddExecutor", {}, t)}</h2>
          <p>${messageHtml("creation.executorDialogHelp", {}, t)}</p>
        </div>
      </header>
      <form class="session-dialog-form wb-form">
        <div class="session-dialog-body executor-dialog-body">
          <fieldset class="executor-category-picker"${editing ? " hidden" : ""}>
            <legend>${messageHtml("creation.executorCategory", {}, t)}</legend>
            <div class="executor-category-choices">
              ${categories
                .map(
                  (item) => `
                <label class="executor-choice">
                  <input type="radio" name="category" value="${item}">
                  <span>${codexIcon(categoryIcons[item])}${messageHtml(categoryLabels[item], {}, t)}</span>
                </label>`,
                )
                .join("")}
            </div>
          </fieldset>
          <div class="executor-config-fields" data-executor-options hidden>
            <div class="wb-field" data-executor-provider-field><span></span><select name="provider" required></select></div>
            <label class="wb-field"><span>${messageHtml("creation.mediaModel", {}, t)}</span><select name="model" required></select></label>
          </div>
          <p data-executor-unavailable class="executor-form-notice" role="status" hidden></p>
          <p data-executor-use class="executor-form-notice" hidden>${messageHtml("creation.executorConfigOnly", {}, t)}</p>
          <section class="media-cli-registrations" data-executor-cli hidden></section>
          <div class="executor-credentials" data-executor-credentials hidden>
            <label class="wb-field"><span>${messageHtml("creation.credentialSettings", {}, t)}</span><select name="credentialId" required></select></label>
            <button class="wb-button executor-add-credential" type="button" data-add-credential>${codexIcon("plus")}${messageHtml("creation.credentialAdd", {}, t)}</button>
            <details class="executor-advanced">
              <summary>${messageHtml("creation.executorAdvanced", {}, t)}</summary>
              <label class="wb-field"><span>${messageHtml("creation.mediaName", {}, t)}</span><input name="displayName" maxlength="80"></label>
            </details>
          </div>
          <p class="executor-form-notice" role="status" data-media-config-status hidden></p>
        </div>
        <footer class="session-dialog-actions">
          <button type="button" class="session-button" data-media-dismiss>${messageHtml("common.cancel", {}, t)}</button>
          <button type="submit" class="session-button primary">${messageHtml("creation.mediaTestSave", {}, t)}</button>
        </footer>
      </form>`;
}
